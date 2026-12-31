"""Run one installed Keplith worker in its own disposable Windows job."""

from contextlib import ExitStack
import hashlib
from http.client import HTTPConnection
import json
import msvcrt
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
from uuid import UUID

import win32api
import win32con
import win32event
import win32job
import win32process


HERE = Path(__file__).resolve().parent
LIMITS = win32job.JobObjectExtendedLimitInformation


class Worker:
    def __init__(self, root, build, port, worker_key, *, fault="", version="1", caller=None):
        self.root = Path(root).resolve()
        if any((p / ".git").exists() for p in (self.root, *self.root.parents)):
            raise ValueError("worker directory must be outside repositories")
        self.python = Path(build).resolve() / "worker/Scripts/python.exe"
        self.port, self._worker_key, self._caller = port, worker_key, caller
        self.fault, self.version = fault, version
        self.instance = self.last_run = self.last_attempt = None
        self.stopped = self.cleaned = False
        self._registered = threading.Event()
        self.exitcode = None

    def __enter__(self):
        self._scope = ExitStack()
        try:
            self.cwd = Path(self._scope.enter_context(
                tempfile.TemporaryDirectory(dir=self.root, prefix="worker-")))
            for name in ("serve.py", "evidence.py"):
                shutil.copyfile(HERE / name, self.cwd / name)
            self.digest = hashlib.sha256((self.cwd / "evidence.py").read_bytes()).hexdigest()
            (self.cwd / "fault").write_text(self.fault, encoding="ascii")
            (self.cwd / "version").write_text(self.version, encoding="ascii")
            (self.cwd / "calls").touch(exist_ok=False)
            self._start()
            return self
        except BaseException:
            self._scope.close()
            raise

    def _start(self):
        # Attach before resuming so the venv launcher and every child share
        # this one job. Never find or terminate processes by PID or name.
        self._job = win32job.CreateJobObject(None, "")
        self._scope.callback(self._job.Close)
        limits = win32job.QueryInformationJobObject(self._job, LIMITS)
        limits["BasicLimitInformation"]["LimitFlags"] |= win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        win32job.SetInformationJobObject(self._job, LIMITS, limits)
        env = {k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR")}
        env.update(TEMP=str(self.cwd), TMP=str(self.cwd), AF_WORKER_KEY=self._worker_key)
        cmd = [str(self.python), "-B", "-E", "-s", "serve.py", "--poll", "--track-instance",
               "--port", str(self.port), "--idle-ms", "50"]
        read, write = os.pipe()
        output = self._scope.enter_context(os.fdopen(read, "rb"))
        with os.fdopen(write, "wb") as writer, open(os.devnull, "r+b") as null:
            info = win32process.STARTUPINFO()
            info.dwFlags = win32con.STARTF_USESTDHANDLES
            info.hStdInput = info.hStdError = msvcrt.get_osfhandle(null.fileno())
            info.hStdOutput = msvcrt.get_osfhandle(writer.fileno())
            os.set_inheritable(null.fileno(), True)
            os.set_inheritable(writer.fileno(), True)
            self._process, thread, self.pid, _ = win32process.CreateProcess(
                str(self.python), subprocess.list2cmdline(cmd), None, None, True,
                win32con.CREATE_SUSPENDED | win32process.CREATE_NO_WINDOW, env, str(self.cwd), info)
        self._scope.callback(self._process.Close)
        try:
            win32job.AssignProcessToJobObject(self._job, self._process)
            win32process.ResumeThread(thread)
        except BaseException:
            win32api.TerminateProcess(self._process, 1)
            win32event.WaitForSingleObject(self._process, 3000)
            raise
        finally:
            thread.Close()
        self._reader = threading.Thread(target=self._listen, args=(output,), daemon=True)
        self._reader.start()

    def _listen(self, output):
        # The installed worker only prints this line after validating registration.
        # Drain the remaining stdout to prevent back pressure. Do not retain logs.
        line = output.readline(80).strip()
        try:
            if line.startswith(b"instance "):
                self.instance = str(UUID(line[9:].decode("ascii")))
        except ValueError:
            pass
        self._registered.set()
        while output.read(4096):
            pass

    def _request(self, *, drain=False):
        path = f"/workers/{self.instance}"
        if drain:
            path = f"/worker/instances/{self.instance}/drain"
        key = self._worker_key if drain else self._caller
        conn = HTTPConnection("127.0.0.1", self.port, timeout=4)
        try:
            conn.request("POST" if drain else "GET", path, b"{}" if drain else None,
                         {"Authorization": "Bearer " + key, "Content-Type": "application/json"})
            with conn.getresponse() as response:
                if response.status != 200:
                    raise RuntimeError(f"worker control HTTP {response.status}")
                data = json.loads(response.read(8192))
        finally:
            conn.close()
        if data.get("id") != self.instance:
            raise RuntimeError("worker identity mismatch")
        if drain:
            if data.get("drainRequested") is not True:
                raise RuntimeError("drain not confirmed")
        elif (data["agent"], data["version"], data["worker"]) != ("onceseen-evidence", self.version, "A"):
            raise RuntimeError("worker binding mismatch")
        return data

    def ready(self, timeout=8):
        if not self._registered.wait(timeout):
            raise TimeoutError("worker registration pending")
        if not self.instance:
            raise RuntimeError("worker failed to register")
        if self._caller:
            self._request()
        return self.instance

    def release(self):
        (self.cwd / "release").touch()

    @property
    def calls(self):
        if hasattr(self, "_count"):
            return self._count
        try:
            raw = (self.cwd / "calls").read_bytes()
        except OSError:
            return None
        return len(raw) if not raw.strip(b"1") else None

    def wait_exit(self, timeout=15):
        if self.exitcode is not None:
            return self.exitcode
        if win32event.WaitForSingleObject(self._process, int(timeout * 1000)) != win32event.WAIT_OBJECT_0:
            raise TimeoutError("worker exit pending")
        self.exitcode = win32process.GetExitCodeProcess(self._process)
        return self.exitcode

    def kill(self):
        win32job.TerminateJobObject(self._job, 1)
        return self.wait_exit()

    def _active(self):
        stats = win32job.QueryInformationJobObject(self._job, win32job.JobObjectBasicAccountingInformation)
        return stats["ActiveProcesses"]

    def _stop(self):
        # Negative tests explicitly await an abnormal exit. Any other
        # unexpected exit or missing confirmation must fail the normal run.
        observed = self.exitcode is not None
        if not observed and self._active():
            self.ready()
            self._request(drain=True)
        if self.wait_exit():
            if not observed:
                raise RuntimeError("unexpected worker exit")
            return
        if self._caller:
            view = self._request()
            self.last_run, self.last_attempt = view["lastRunId"], view["lastAttempt"]
            self.stopped = bool(view["status"] == "stopped" and view["stoppedAt"]
                                and view["drainRequestedAt"])
            if not self.stopped:
                raise RuntimeError("worker stop not confirmed")

    def __exit__(self, exc_type, exc, tb):
        try:
            self._stop()
        finally:
            with self._scope:
                if self._active():
                    self.kill()
                self._reader.join(timeout=3)
                self.peak_bytes = win32job.QueryInformationJobObject(self._job, LIMITS)["PeakJobMemoryUsed"]
                self._count = self.calls
                self._worker_key = self._caller = None
                if self._active() or self._reader.is_alive():
                    raise RuntimeError("worker process cleanup incomplete")
            self.cleaned = not self.cwd.exists()
