"""One-shot transport faults for the isolated local Keplith trial only."""

from collections import Counter
from hashlib import blake2s
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
import secrets
from threading import Event, Lock, Thread


_HOST = "127.0.0.1"
_LIMIT = 1024 * 1024
_ID = r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}"
_ROUTES = {
    "POST": {
        "/runs": "submit",
        f"/runs/{_ID}/cancel": "cancel",
        "/worker/instances": "register",
        **{f"/worker/instances/{_ID}/{op}": op for op in ("pulse", "claim", "drain", "stopped")},
        f"/worker/runs/{_ID}/complete": "publish",
        f"/worker/runs/{_ID}/renew": "renew",
        f"/worker/runs/{_ID}/heartbeat": "heartbeat",
    },
    "GET": {
        f"/runs/{_ID}": "get",
        f"/runs/{_ID}/waiting": "waiting",
        r"/runs\?limit=[0-9]{1,3}(?:&(?:agent|version|state|cursor)=[A-Za-z0-9._%+~-]+)*": "list",
        f"/workers(?:/{_ID})?": "workers",
    },
}
_HEADERS = ("Authorization", "Content-Type", "Idempotency-Key", "X-Run-Recovery", "X-Function-Timing")


def _fact(raw):
    """Keep only well-formed identifiers for the independent fault observer."""
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        return {}
    if not isinstance(data, dict):
        return {}
    fact = {k: v for k in ("id", "publicationId")
            if isinstance(v := data.get(k), str) and re.fullmatch(_ID, v)}
    if type(data.get("attempt")) is int and 0 <= data["attempt"] <= 2**31 - 1:
        fact["attempt"] = data["attempt"]
    if data.get("worker") in ("A", "B"):
        fact["worker"] = data["worker"]
    if data.get("state") in ("waiting", "running", "succeeded", "unconfirmed", "failed", "cancelled"):
        fact["state"] = data["state"]
    return fact


class _Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, format, *args):
        pass  # No URL, error message, or client address in trial logs.

    def do_POST(self):
        route = next((k for path, k in _ROUTES[self.command].items() if re.fullmatch(path, self.path)), None)
        length = self.headers.get("Content-Length", "0")
        if (route is None or self.headers.get("Transfer-Encoding") is not None
                or len(self.headers.get_all("Content-Length", [])) > 1
                or not re.fullmatch("[0-9]{1,7}", length) or int(length) > _LIMIT):
            return self.send_error(400)
        headers = {h: self.headers[h] for h in _HEADERS if h in self.headers}
        upstream = HTTPConnection(_HOST, self.server.upstream, timeout=self.timeout)
        try:
            raw = self.rfile.read(int(length))
            if len(raw) != int(length) or self.server._before(route, raw, headers):
                return  # Close with no reply, exactly as on a dropped submission.
            upstream.request(self.command, self.path, raw or None, headers)
            with self.server.lock:
                self.server.sent[route] += 1
            with upstream.getresponse() as response:
                size = response.length
                body = response.read(_LIMIT + 1)
                if len(body) > _LIMIT or (size is not None and len(body) != size):
                    return  # Never turn a short upstream read into a valid receipt.
                if self.server._after(route, response.status, body):
                    return
                self.send_response_only(response.status)
                if response.status != 204:
                    self.send_header("Content-Length", str(len(body)))
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
        except (HTTPException, OSError):
            # Preserve an uncertain outcome. Never retry or invent an HTTP error.
            return
        finally:
            upstream.close()

    do_GET = do_POST


class TrialProxy(ThreadingHTTPServer):
    """Loopback ports only. Counts include requests cut before forwarding."""

    daemon_threads = False  # Join in-flight handlers before leaving the trial.
    allow_reuse_address = False

    def __init__(self, port: int):
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError("expected a control port")
        self.upstream = port
        self.lock = Lock()
        self._dropped = Event()
        self.cancel_held, self.forward_cancel = Event(), Event()
        self.hold_cancel = False
        self._armed = None
        self.fact = {}
        self.seen, self.sent, self._statuses = Counter(), Counter(), {}
        self._salt = secrets.token_bytes(32)
        self._previous = self._expected = self.matched = self.same_submission = None
        super().__init__((_HOST, 0), _Handler)
        self.port = self.server_port
        self._listener = Thread(target=self.serve_forever, args=(0.02,))

    def __enter__(self):
        self._listener.start()
        return self

    def __exit__(self, *exc):
        self.forward_cancel.set()
        self.shutdown()
        self._listener.join()
        self.server_close()
        self._previous = self._expected = self._salt = None

    def inject(self, kind, when):
        if kind not in ("submit", "register", "claim", "publish", "cancel") or when not in ("before", "after"):
            raise ValueError("unsupported trial fault")
        with self.lock:
            if self._armed:
                raise RuntimeError("a drop is pending")
            self._dropped.clear()
            self.fact = {}
            self._armed = kind, when

    def wait_drop(self, timeout):
        return self._dropped.wait(timeout)

    def count(self, kind):
        with self.lock:
            return self.seen[kind]

    def forwarded(self, kind):
        with self.lock:
            return self.sent[kind]

    def status(self, kind):
        with self.lock:
            return self._statuses.get(kind)

    def expect_submit(self, text: str, *, agent="onceseen-evidence", version="1"):
        # Mirror the SDK's wire encoding, not the worker's parsed representation.
        payload = json.dumps(dict(agent=agent, version=version, input=text)).encode("ascii")
        with self.lock:
            self.matched = None
            self._expected = blake2s(payload, key=self._salt).digest()

    def _consume(self):
        self._armed = None
        self._dropped.set()
        return True

    def _before(self, kind, raw, headers):
        if kind == "cancel" and self.hold_cancel:
            self.cancel_held.set()
            if not self.forward_cancel.wait(8):
                return True
        with self.lock:
            self.seen[kind] += 1
            self._statuses[kind] = None
            if kind == "submit":
                key = headers.get("Idempotency-Key", "").encode("latin1")
                digest = blake2s(raw, key=self._salt).digest()
                self.matched = self._expected == digest if self._expected else None
                self._expected = None
                current = blake2s(digest + key, key=self._salt).digest() if key else None
                self.same_submission = self._previous is not None and self._previous == current
                self._previous = current
            return self._armed == (kind, "before") and self._consume()

    def _after(self, kind, status, body):
        with self.lock:
            self._statuses[kind] = status
            if self._armed != (kind, "after") or status != (202 if kind == "submit" else 200):
                return False
            fact = _fact(body)
            if kind == "claim" and ("id" not in fact or not fact.get("attempt")):
                return False  # An empty poll is never evidence of granted execution.
            self.fact = fact
            return self._consume()
