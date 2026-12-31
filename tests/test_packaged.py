"""Opt-in tests of the frozen native host over stdio, without Chrome or registration."""

import json
import msvcrt
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import time
import unittest
from contextlib import contextmanager

import win32pipe

from onceseen import ORIGIN, transport


BUNDLE = Path(__file__).resolve().parents[1] / ".local" / "lab" / "OnceSeen"
TOKEN, SECOND = "1" * 32, "2" * 32
FULL, POPUP = "a" * 32, "b" * 32
HOST, EPOCH = "alpha.test", "c" * 32
PAGE = dict(url="https://alpha.test/articles/17", title="给助手一段更长的过去",
            paragraphs=["Agent 如何保留以前的经历？", "图二把长期记忆分为三类。"])
DENIED = {"ok": False, "error": "denied"}
OK = {"ok": True}


def encode(message):
    body = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return struct.pack("<I", len(body)) + body


class Port:
    """Play Chrome's side of the wire independently of the host's codecs."""

    def __init__(self, process):
        self.process = process
        self.seq = 0

    def _read(self, size, deadline):
        handle = msvcrt.get_osfhandle(self.process.stdout.fileno())
        data = bytearray()
        while len(data) < size:
            if time.monotonic() > deadline:
                raise TimeoutError("packaged host response timed out")
            available = win32pipe.PeekNamedPipe(handle, 0)[1]
            if not available:
                time.sleep(0.005)
                continue
            data.extend(self.process.stdout.read(min(size - len(data), available)))
        return bytes(data)

    def send(self, op, **fields):
        frame = dict(v=1, seq=self.seq, op=op, proof={HOST: EPOCH})
        frame.update(fields)
        self.seq += 1
        self.process.stdin.write(encode(frame))
        self.process.stdin.flush()
        deadline = time.monotonic() + 15
        size, = struct.unpack("<I", self._read(4, deadline))
        if not 0 < size <= 512 * 1024:
            raise AssertionError("invalid response length")
        return json.loads(self._read(size, deadline).decode("utf-8"))


class FrozenHost(unittest.TestCase):
    """Child-only LOCALAPPDATA override. Never copy a store or install a host."""

    def copy_host(self, bundle, *, lab):
        self.assertEqual((bundle / "_internal" / "lab.flag").is_file(), lab)
        base = Path(self.enterContext(tempfile.TemporaryDirectory())) / "合成 宿主"
        base.mkdir()
        self.exe = base / "OnceSeen.exe"
        shutil.copyfile(bundle / self.exe.name, self.exe)
        shutil.copytree(bundle / "_internal", base / "_internal")
        self.assertEqual((base / "_internal" / "lab.flag").is_file(), lab)
        self.local = base / "local"
        self.local.mkdir()
        self.command = [str(self.exe), ORIGIN, "--parent-window=0"]
        self.options = dict(cwd=base, creationflags=subprocess.CREATE_NO_WINDOW,
                            env={**os.environ, "LOCALAPPDATA": str(self.local)})

    @contextmanager
    def port(self):
        with subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, bufsize=0, **self.options) as process:
            try:
                yield Port(process)
                tail, errors = process.communicate(timeout=5)
                self.assertEqual((process.returncode, tail, errors), (0, b"", b""))
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait(timeout=5)


if os.getenv("ONCESEEN_PACKED_TESTS") == "1":
    class PackagedPortTests(FrozenHost):
        def setUp(self):
            self.assertTrue((BUNDLE / "_internal" / "lab.flag").is_file(),
                            "Build the isolated lab with tools/build.ps1 -TestBuild")
            self.copy_host(BUNDLE, lab=True)
            self.home = self.exe.parent / "test-data"
            self.home.mkdir()
            (self.home / ".lab").touch()
            (self.home / "clock.txt").write_text("1798516800000", encoding="ascii")
            self.addCleanup(self.wait_for_service_exit)

        def wait_for_service_exit(self):
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                with transport.writer_guard(self.home) as free:
                    if free:
                        break
                time.sleep(0.1)
            self.assertTrue(free, "packaged service did not release the writer")
            time.sleep(0.25)  # Allow the bootloader to release the copied executable.
            self.assertFalse((self.local / "OnceSeen-RecallLab").exists())

        def search_key(self, port, view):
            response = port.send("search", view=view, query="记忆", period="all")
            self.assertTrue(response["ok"])
            card, = response["result"]["cards"]
            self.assertEqual((card["url"], card["quote"]), (PAGE["url"], PAGE["paragraphs"][1]))
            return card["key"]

        def test_pairing_view_isolation_reconnect_and_invalid_frames(self):
            with self.port() as invalid:
                self.assertEqual(invalid.send("hello", token=TOKEN, v=2), DENIED)
            with self.port() as first:
                self.assertEqual(first.send("hello", token=TOKEN), dict(ok=True, paired=False))
                self.assertRegex(first.send("begin")["pairCode"], r"^[0-9]{6}$")
                for _ in range(50):
                    paired = first.send("confirm")
                    if "pairCode" not in paired:
                        break
                    time.sleep(0.01)
                self.assertEqual(paired, dict(ok=True, paired=True))
                for view, scope in ((FULL, "*"), (POPUP, HOST)):
                    self.assertEqual(first.send("bind", view=view, scope=scope), OK)
                self.assertEqual(first.send("grant", view=FULL, host=HOST, epoch=EPOCH), OK)
                revision = first.send("status")["revision"]
                self.assertEqual(first.send("observe", event="d" * 32, revision=revision, **PAGE), OK)
                full = self.search_key(first, FULL)
                popup = self.search_key(first, POPUP)
                self.assertEqual(first.send("open", view=POPUP, key=full), DENIED)
                self.assertEqual(first.send("open", view=POPUP, key=popup), dict(ok=True, url=PAGE["url"]))

                with self.port() as second:
                    self.assertEqual(second.send("hello", token=SECOND), dict(ok=True, paired=False))
                    self.assertEqual(second.send("begin"), DENIED)
                    self.assertEqual(second.send("status"), DENIED)
                    self.assertEqual(second.send("bind", view=FULL, scope="*"), DENIED)

                with self.port() as other:
                    self.assertEqual(other.send("hello", token=TOKEN), dict(ok=True, paired=True))
                    self.assertEqual(other.send("bind", view=FULL, scope="*"), OK)
                    self.search_key(other, FULL)
                    self.assertEqual(other.send("open", view=FULL, key=full), DENIED)
                    self.assertEqual(other.send("verify", key=popup, **PAGE), DENIED)
                self.assertEqual(first.send("verify", key=popup, **PAGE),
                                 dict(ok=True, landing="located", index=1))

            # The original full-page key was never redeemed. Reusing the token,
            # view ID, proof and query still cannot transfer it to a new bridge.
            with self.port() as fresh:
                self.assertEqual(fresh.send("hello", token=TOKEN), dict(ok=True, paired=True))
                self.assertEqual(fresh.send("search", view=FULL, query="记忆", period="all"), DENIED)
                self.assertEqual(fresh.send("bind", view=FULL, scope="*"), OK)
                key = self.search_key(fresh, FULL)
                self.assertEqual(fresh.send("open", view=FULL, key=full), DENIED)
                self.assertEqual(fresh.send("open", view=FULL, key=key), dict(ok=True, url=PAGE["url"]))
                self.assertEqual(fresh.send("open", view=FULL, key=key), DENIED)

            # Both bodies are valid JSON. A permissive length parser would answer hello.
            body = encode(dict(op="hello", v=1, seq=0, token=TOKEN))[4:]
            oversized = body.ljust(512 * 1024 + 1, b" ")
            for frame in (struct.pack("<I", len(body) + 1) + body,
                          struct.pack("<I", len(oversized)) + oversized):
                with self.subTest(frame_size=len(frame)):
                    host = subprocess.run(self.command, input=frame, capture_output=True,
                                          timeout=15, check=True, **self.options)
                    self.assertEqual((host.stdout, host.stderr), (b"", b""))
