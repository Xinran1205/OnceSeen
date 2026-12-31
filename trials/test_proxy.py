"""Exercise the fault observer against disposable loopback endpoints, never the platform."""

from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection, RemoteDisconnected
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from threading import Thread
import unittest
from uuid import uuid4

from proxy import TrialProxy


HOST = "127.0.0.1"
RUN, INSTANCE, PUBLICATION = (str(uuid4()) for _ in range(3))
CLAIM = f"/worker/instances/{INSTANCE}/claim"
BODY = json.dumps(dict(agent="onceseen-evidence", version="1", input="合成试验")).encode()


class _Echo(BaseHTTPRequestHandler):
    def do_POST(self):
        self.server.calls += 1
        size = int(self.headers.get("Content-Length", "0"))
        self.server.request_fields = self.path, self.headers, self.rfile.read(size)
        status, payload = self.server.reply
        body = json.dumps(payload).encode() if status != 204 else b""
        self.send_response_only(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST


class FaultTests(unittest.TestCase):
    def setUp(self):
        self.target = self.enterContext(HTTPServer((HOST, 0), _Echo))
        self.target.calls = 0
        self.target.reply = 202, dict(id=RUN)
        thread = Thread(target=self.target.serve_forever, args=(0.02,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.target.shutdown)
        self.p = self.enterContext(TrialProxy(self.target.server_port))
        self.key = str(uuid4())

    def post(self, path="/runs", body=BODY):
        conn = HTTPConnection(HOST, self.p.port, timeout=3)
        try:
            conn.request("POST", path, body, {"Authorization": "Bearer synthetic", "Idempotency-Key": self.key,
                                             "X-Run-Recovery": "1", "Content-Type": "application/json"})
            with conn.getresponse() as response:
                return response.status, response.read()
        finally:
            conn.close()

    def test_before_drop_no_forward_and_exact_replay(self):
        self.p.expect_submit("合成试验")
        self.p.inject("submit", "before")
        with self.assertRaises(RemoteDisconnected):
            self.post()
        self.assertTrue(self.p.wait_drop(0))
        self.assertEqual((self.p.fact, self.target.calls), ({}, 0))
        self.assertTrue(self.p.matched)
        self.assertEqual(self.post()[0], 202)
        path, headers, body = self.target.request_fields
        self.assertEqual((path, body, headers["Idempotency-Key"]), ("/runs", BODY, self.key))
        self.assertEqual(headers["Authorization"], "Bearer synthetic")
        self.assertTrue(self.p.same_submission)
        self.assertEqual((self.p.count("submit"), self.p.forwarded("submit"), self.target.calls), (2, 1, 1))
        self.key = str(uuid4())
        self.post()
        self.assertFalse(self.p.same_submission)
        self.p.expect_submit("合成试验")
        self.post(body=BODY + b" ")
        self.assertFalse(self.p.same_submission)
        self.assertFalse(self.p.matched)

    def test_empty_claim_and_conflicts_pass_without_consuming_drop(self):
        self.p.inject("claim", "after")
        for status in (204, 410, 409):
            self.target.reply = status, {}
            self.assertEqual(self.post(CLAIM)[0], status)
            self.assertFalse(self.p.wait_drop(0))
        self.target.reply = 200, dict(id=RUN, attempt=1, grantId=str(uuid4()), input="仅限合成")
        with self.assertRaises(RemoteDisconnected):
            self.post(CLAIM)
        self.assertEqual(self.target.request_fields[1]["X-Run-Recovery"], "1")
        self.assertTrue(self.p.wait_drop(0))
        self.assertEqual(self.p.fact, dict(id=RUN, attempt=1))
        self.assertEqual((self.p.count("claim"), self.p.status("claim")), (4, 200))
        self.assertEqual(self.post(CLAIM)[0], 200)

    def test_dropped_receipts_keep_only_expected_metadata(self):
        for kind, path, meta in [
            ("register", "/worker/instances", dict(id=INSTANCE, worker="A")),
            ("publish", f"/worker/runs/{RUN}/complete",
             dict(id=RUN, attempt=1, worker="A", publicationId=PUBLICATION, state="succeeded")),
            ("cancel", f"/runs/{RUN}/cancel", dict(id=RUN, attempt=0, state="cancelled")),
        ]:
            self.target.reply = 200, {**meta, "rawReturn": "不得记录", "result": {"body": "不得记录"}}
            self.p.inject(kind, "after")
            self.assertFalse(self.p.wait_drop(0))
            with self.assertRaises(RemoteDisconnected):
                self.post(path)
            self.assertTrue(self.p.wait_drop(0))
            self.assertEqual(self.p.fact, meta)
            self.assertEqual(self.p.forwarded(kind), 1)

    def test_one_drop_under_concurrent_submission_no_hidden_retries(self):
        self.p.inject("submit", "after")
        with self.assertRaises(RuntimeError):
            self.p.inject("cancel", "before")
        with ThreadPoolExecutor(3) as pool:
            calls = [pool.submit(self.post) for _ in range(3)]
        self.assertEqual(sum(isinstance(c.exception(), RemoteDisconnected) for c in calls), 1)
        self.assertEqual(sum(c.result()[0] == 202 for c in calls if not c.exception()), 2)
        self.assertEqual((self.p.fact, self.target.calls), (dict(id=RUN), 3))

    def test_capacity_reply_and_readback_are_forwarded_unchanged(self):
        rejection = dict(code="RUN_CAPACITY_FULL")
        self.target.reply = 503, rejection
        self.assertEqual(self.post(), (503, json.dumps(rejection).encode()))
        self.assertEqual(self.p.status("submit"), 503)
        receipt = dict(id=RUN, attempt=0, state="waiting")
        self.target.reply = 200, receipt
        conn = HTTPConnection(HOST, self.p.port, timeout=3)
        try:
            conn.request("GET", f"/runs/{RUN}", headers={"Authorization": "Bearer synthetic"})
            with conn.getresponse() as response:
                self.assertEqual((response.status, json.loads(response.read())), (200, receipt))
        finally:
            conn.close()
        self.assertEqual((self.p.count("get"), self.p.count("submit"), self.target.calls), (1, 1, 2))
        self.assertEqual(self.p.fact, {})

    def test_only_trial_routes_on_one_loopback_port(self):
        self.assertEqual(self.p.server_address[0], HOST)
        for path in ("/other", "/worker/claim", "http://invalid.test/runs", "/runs/unknown/cancel"):
            self.assertEqual(self.post(path)[0], 400)
        self.assertEqual(self.target.calls, 0)
