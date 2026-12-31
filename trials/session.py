"""Trusted trial supervisor. Only the inner evidence message goes to the rule."""
from contextlib import closing
import hashlib
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys
from threading import RLock
import time

import win32api
import win32process

from evidence import dumps, strict_loads, validate
from oracle import LIMIT, check, require


SOURCE = Path(__file__).resolve().parent


class Application:
    def __init__(self, root, build=None, control=None, proxy=None):
        self.home = root / secrets.token_hex(16)
        self.home.mkdir()
        for name in ("application.py", "evidence.py"):
            shutil.copyfile(SOURCE / name, self.home / name)
        self.digest = hashlib.sha256((self.home / "evidence.py").read_bytes()).hexdigest()
        self.control, self.proxy = control, proxy
        self.route = "platform" if build else "direct"
        self.command = ([str(build / "client/Scripts/python.exe"), "-I", "-B"] if build else
                        [sys.executable, "-I", "-S", "-B"]) + ["application.py"]
        self.env = {k:v for k,v in os.environ.items() if k.upper() in ("SYSTEMROOT","WINDIR","COMSPEC")}
        self.env.update(TEMP=str(self.home), TMP=str(self.home))
        (self.home / "calls").touch(exist_ok=False)
        self.trial = self.home.name
        self.peak_ws = 0

    def invoke(self, cmd):
        if self.control:
            cmd.update(token=self.control.caller,port=self.proxy.port,generation=self.control.generation)
        raw = dumps(cmd).encode()
        with subprocess.Popen(self.command, cwd=self.home, env=self.env, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              creationflags=subprocess.CREATE_NO_WINDOW) as p:
            handle = win32api.OpenProcess(0x410, False, p.pid)
            try:
                out, error = p.communicate(raw,timeout=35)
                self.peak_ws = max(self.peak_ws,win32process.GetProcessMemoryInfo(handle)["PeakWorkingSetSize"])
            except BaseException:
                p.kill()
                p.communicate()
                raise
            finally:
                handle.Close()
        if p.returncode == 71 and cmd.get("fault") == "crash":
            return {"status":"crashed"}
        if p.returncode or error:
            raise RuntimeError(f"isolated application ended unexpectedly ({p.returncode})")
        reply = strict_loads(out.decode())
        require(reply.pop("rule") == self.digest)
        return reply

    @property
    def calls(self):
        try:
            raw = (self.home / "calls").read_bytes()
        except OSError:
            return None
        return len(raw) if not raw.strip(b"1") else None

    @property
    def owner(self):
        if not self.control:
            return None
        identity = [self.control.generation,self.proxy.port,self.control.caller]
        return hashlib.sha256(dumps(identity).encode()).hexdigest()

    def entries(self):
        path = self.home / "steps.sqlite"
        if not path.is_file():
            return []
        with closing(sqlite3.connect(path)) as db:
            db.row_factory = sqlite3.Row
            return [dict(row) for row in db.execute("SELECT * FROM steps")]


class Step:
    """A local query generation. Re-granting never recreates a discarded mapping."""

    def __init__(self, app, batch, *, budget=LIMIT):
        self.app = app
        self.batch = batch
        self.step = secrets.token_hex(16)
        self.epoch = secrets.token_hex(16)
        self.request = batch.request if batch else None
        self.until = time.monotonic() + budget
        self.lock = RLock()
        self.accepted = False
        self.invalid = None
        self.owner = app.owner
        self.sdk = app.home / (self.step + ".sdk")

    def invalidate(self, reason):
        with self.lock:
            self.invalid = reason
            self.batch = None

    def active(self):
        if time.monotonic() >= self.until:
            self.invalidate("timeout")
        return bool(self.batch and not self.invalid and not self.accepted)

    def call(self, op, *, fault="", confirmed=False, timeout=None, bypass=False):
        with self.lock:
            if self.request is None:
                return {"status":"empty"}
            if op not in ("start","resume","get","diagnose","wait","cancel"):
                return {"status":"invalid"}
            if op == "cancel":
                self.invalidate("cancel")
            if op in ("start","resume"):
                if not self.active():
                    return {"status":"expired"}
                if (op == "resume" and confirmed is not True) or self.owner != self.app.owner:
                    return {"status":"frozen"}
        # The readiness probe performs I/O. Revocation during that call wins.
        if op in ("start","resume") and self.app.control and not self.app.control.healthy():
            return {"status":"frozen"}
        with self.lock:
            cmd = dict(op=op,step=self.step,request=self.request,epoch=self.epoch,route=self.app.route,
                       until=self.until,confirmed=confirmed,fault=fault)
            if op in ("start","resume"):
                if not self.active():
                    return {"status":"expired"}
                if self.owner != self.app.owner:
                    return {"status":"frozen"}
                self.batch.verify()
                require(self.batch.request == self.request)
                if op == "start":
                    doc = validate(self.batch.text)
                    require(doc["request"] == self.request)
                    expected = [dict(key=k,within=v["within"],event="foreground",quote=v["quote"])
                                for k,v in self.batch.mapping.items()]
                    require(doc["evidence"] == expected)
                    cmd["text"] = self.batch.text
                    if bypass:
                        # Separate negative trial, never accept arbitrary raw input.
                        cmd.update(bypass=True,text="{}")
            if op == "wait":
                cmd["until"] = time.monotonic() + timeout if timeout else self.until
        # Never hold the local lock during the network wait.
        result = self.app.invoke(cmd)
        if result["status"] == "timeout":
            self.invalidate("timeout")
        with self.lock:
            if not self.active() or self.owner != self.app.owner:
                result.pop("report",None)
            elif "report" in result:
                try:
                    self.batch.verify()
                except (TypeError,ValueError,RecursionError):
                    self.invalidate("lost_mapping")
                    result.pop("report",None)
        return result

    def decide(self, result):
        # Check a single snapshot against the actual persisted delivery. The
        # caller cannot fix a wrong citation by substituting a better answer.
        with self.lock:
            if not self.active():
                return "expired"
        try:
            raw = dumps(result)
            snapshot = strict_loads(raw)
        except (TypeError,ValueError,RecursionError):
            return "pending"
        if not isinstance(snapshot,dict) or "report" not in snapshot:
            return "pending"
        path = self.app.home / "steps.sqlite"
        if not path.is_file():
            return "pending"
        fingerprint = hashlib.sha256(raw.encode()).hexdigest()
        with closing(sqlite3.connect(path.as_uri()+"?mode=rw", uri=True)) as db:
            # Acquire the database writer before the local lock so revocation
            # is never blocked by another process or by a network wait.
            db.execute("BEGIN IMMEDIATE")
            with self.lock:
                if not self.active() or self.owner != self.app.owner:
                    return "expired"
                try:
                    self.batch.verify()
                except (TypeError,ValueError,RecursionError):
                    self.invalidate("lost_mapping")
                    return "expired"
                row = db.execute("""SELECT status FROM steps WHERE step=? AND epoch=? AND request=?
                                    AND route=? AND owner IS ? AND reply_digest=? AND accepted=0""",
                                 (self.step,self.epoch,self.request,self.app.route,self.owner,fingerprint)).fetchone()
                if not row or row[0] != snapshot.get("status"):
                    return "pending"
                verdict = check(self.batch,snapshot["report"])
                if verdict not in ("possible_match","excluded"):
                    return verdict
                if not self.active():
                    return "expired"
                db.execute("UPDATE steps SET accepted=1 WHERE step=?",(self.step,))
                db.commit()
                self.accepted = True
                self.batch = None
                return verdict
