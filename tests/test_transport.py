"""Use real Windows process boundaries and only synthetic data under TemporaryDirectory."""

import io
import os
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from onceseen import transport as ipc


ORIGIN = "chrome-extension://" + "a" * 32 + "/"


def command(mode, home):
    return [sys.executable, "-B", str(Path(__file__).resolve()), mode, str(home)]


def service(home):
    ipc._IDLE = 0.55
    ipc._TIMEOUT = 0.5
    with (home / "starts").open("a") as out:
        out.write(f"{os.getpid()}\n")
    busy = False

    def handle(connection, message):
        nonlocal busy
        if busy:
            (home / "overlap").touch()
        busy = True
        with (home / "events").open("a") as out:
            out.write(f"{connection} {message['op']}\n")
        if message["op"] == "wait":
            time.sleep(0.25)
        elif message["op"] == "parallel":
            time.sleep(0.02)
        busy = False
        return {"connection": connection, "pid": os.getpid(), "value": message.get("value")}

    ipc.serve(home, handle)


def packet(body):
    return struct.pack("<I", len(body)) + body


class TransportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name) / "合成 传输"
        self.service = command("--serve", self.home)

    def tearDown(self):
        if self.home.exists():
            deadline = time.monotonic() + 4
            while True:
                with ipc.writer_guard(self.home) as free:
                    if free:
                        break
                if time.monotonic() >= deadline:
                    self.fail("service did not release the writer")
                time.sleep(0.04)
        self.temp.cleanup()

    def events(self):
        source = self.home / "events"
        return source.read_text().splitlines() if source.exists() else []

    def admin(self, op):
        return ipc.request(self.home, self.service, {"op": op})

    def chrome(self, data, origin=ORIGIN):
        child = subprocess.run(command("--bridge", self.home) + [origin], input=data,
                               capture_output=True, timeout=8, check=True)
        self.assertEqual(child.stderr, b"")
        return io.BytesIO(child.stdout)

    def test_bad_origin_never_starts_service(self):
        self.assertEqual(self.chrome(ipc._encode({"op": "ping"}), ORIGIN + "bad").read(), b"")
        self.assertFalse(self.home.exists())

    def test_interactive_port_keeps_identity_and_cannot_become_admin(self):
        text = "合成\n" * 30000
        frames = self.chrome(
            ipc._encode({"op": "ping", "connectionId": "admin:fake", "role": "admin"})
            + ipc._encode({"op": "large", "value": text})
            + ipc._encode({"op": "_disconnect"})
            + ipc._encode({"op": "never"})
        )
        one = ipc._frame(frames.read)
        two = ipc._frame(frames.read)
        self.assertEqual(frames.read(), b"")
        self.assertEqual(text, two["value"])
        self.assertTrue(one["connection"].startswith("browser:"))
        self.assertEqual(one["connection"], two["connection"])
        admin = self.admin("maintenance")
        self.assertTrue(admin["connection"].startswith("admin:"))
        self.assertEqual(admin["pid"], one["pid"])
        old = [row.split()[-1] for row in self.events() if row.startswith(one["connection"])]
        self.assertEqual(old, ["ping", "large", "_disconnect"])

    def test_duplicate_invalid_numbers_unicode_and_byte_limit(self):
        for data in (
            packet(b'{"op":"ok","op":"again"}'), packet(b'{"x":{"v":1,"v":2}}'),
            packet(b'{"v":NaN}'), packet(b'{"v":1e309}'), packet(b'{"v":"\xff"}'),
            packet(br'{"v":"\ud800"}'), packet(b"[]"), packet(b""),
            struct.pack("<I", ipc.MAX_FRAME + 1),
        ):
            with self.subTest(data=data), self.assertRaises(ValueError):
                ipc._frame(io.BytesIO(data).read)
        body = {"op": "a" * (ipc.MAX_FRAME - len(b'{"op":""}'))}
        self.assertEqual(len(ipc._encode(body)), ipc.MAX_FRAME + 4)
        with self.assertRaises(ValueError):
            ipc._encode({"op": body["op"][:-1] + "字"})

    def test_truncated_input_never_reaches_handler(self):
        valid = ipc._encode({"op": "never"})
        for data in (valid[:2], valid[:-1], struct.pack("<I", ipc.MAX_FRAME + 1)):
            with self.subTest(data=data):
                with self.assertRaises((EOFError, ValueError)):
                    ipc._frame(io.BytesIO(data).read)
                self.assertEqual(self.chrome(data).read(), b"")
        self.assertFalse(any("never" in row for row in self.events()))

    def test_bridge_process_exit_revokes_its_connection_only(self):
        with ipc._channel(self.home, self.service, "browser") as live:
            with subprocess.Popen(command("--bridge", self.home) + [ORIGIN],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL) as child:
                child.stdin.write(ipc._encode({"op": "opened"}))
                child.stdin.flush()
                # Do not block on a read if the host fails to produce a reply.
                deadline = time.monotonic() + 5
                while not any(row.endswith(" opened") for row in self.events()):
                    if time.monotonic() >= deadline:
                        child.terminate()
                        self.fail("bridge did not open a session")
                    time.sleep(0.025)
                child.terminate()
                child.wait(timeout=3)
            connection = next(row.split()[0] for row in self.events() if row.endswith(" opened"))
            deadline = time.monotonic() + 2
            while f"{connection} _disconnect" not in self.events():
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.025)
            ipc._send(live, {"op": "still-open"})
            self.assertNotEqual(connection, ipc._receive(live)["connection"])

    def test_six_concurrent_cold_clients_single_writer_and_serial_dispatch(self):
        with ThreadPoolExecutor(6) as pool:
            responses = list(pool.map(self.admin, ["parallel"] * 6))
        self.assertEqual(len({item["pid"] for item in responses}), 1)
        self.assertEqual(len({item["connection"] for item in responses}), 6)
        self.assertEqual(len((self.home / "starts").read_text().splitlines()), 1)
        self.assertFalse((self.home / "overlap").exists())
        with ipc.writer_guard(self.home) as free:
            self.assertFalse(free)
        ipc.serve(self.home, lambda *_: self.fail("second server started"))

    def test_bad_version_and_stalled_partial_frame(self):
        self.admin("start")
        handle = ipc._open(ipc._endpoint(self.home))
        try:
            ipc._send(handle, {"protocol": "old", "role": "admin", "nonce": "x" * 32})
            with self.assertRaises((ipc.pywintypes.error, EOFError)):
                ipc._receive(handle)
        finally:
            handle.Close()
        with ipc._channel(self.home, self.service, "browser") as handle:
            op = ipc._overlap()
            data = b"\x10\x00"
            ipc.file.WriteFile(handle, data, op)
            ipc._finish(handle, op, time.monotonic() + 2)
            with self.assertRaises((ipc.pywintypes.error, EOFError)):
                ipc._receive(handle)
        self.assertEqual(sum(row.startswith("browser:") for row in self.events()), 1)

    def test_client_timeout_does_not_resubmit(self):
        self.admin("start")
        with patch.object(ipc, "_TIMEOUT", 0.09), self.assertRaises(TimeoutError):
            self.admin("wait")
        self.assertEqual(sum(row.endswith(" wait") for row in self.events()), 1)

    def test_disconnected_request_waiting_for_writer_is_dropped(self):
        with ipc._channel(self.home, self.service, "admin") as slow:
            with ipc._channel(self.home, self.service, "browser") as queued:
                ipc._send(slow, {"op": "wait"})
                deadline = time.monotonic() + 2
                while not any(row.endswith(" wait") for row in self.events()):
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(0.01)
                ipc._send(queued, {"op": "stale"})
            ipc._receive(slow)
        self.admin("after")
        self.assertFalse(any(row.endswith(" stale") for row in self.events()))

    def test_acl_and_peer_identity_fail_closed(self):
        self.home.mkdir()
        name = ipc._endpoint(self.home)
        listener = ipc._listener(name, first=True)
        try:
            with self.assertRaises(ipc.pywintypes.error):
                ipc._listener(name, first=True)
            sd = ipc.security.GetSecurityInfo(
                listener, ipc.security.SE_KERNEL_OBJECT, ipc.con.DACL_SECURITY_INFORMATION,
            )
            dacl = sd.GetSecurityDescriptorDacl()
            self.assertEqual(dacl.GetAceCount(), 1)
            user, logon = ipc._identity(os.getpid())
            self.assertEqual(dacl.GetAce(0)[2], logon)
            with patch.object(ipc.pipe, "GetNamedPipeClientProcessId", return_value=1):
                for foreign in ((user, object()), (object(), logon)):
                    with patch.object(ipc, "_identity", side_effect=[foreign, (user, logon)]):
                        with self.assertRaises(PermissionError):
                            ipc._verify_peer(listener, server=False)
        finally:
            listener.Close()


if __name__ == "__main__":
    if sys.argv[1:2] == ["--serve"]:
        service(Path(sys.argv[2]))
    elif sys.argv[1:2] == ["--bridge"]:
        ipc._TIMEOUT = 2.0
        directory = Path(sys.argv[2])
        ipc.bridge(directory, command("--serve", directory), sys.argv[3], ORIGIN)
    else:
        unittest.main()
