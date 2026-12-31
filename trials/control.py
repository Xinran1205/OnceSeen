"""Disposable Windows loopback control service. Never accepts a database address."""

import base64
import hashlib
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import tarfile
import tempfile
import time


HOST = "127.0.0.1"
PG_PACKAGE = "https://registry.npmjs.org/@embedded-postgres/windows-x64/-/windows-x64-17.12.0-beta.19.tgz"
PG_SHA512 = "BAbR0nRsyJZs/4wO7b5fyF3HsrhTevEo74zUr5nmFS+zX1s7MbrIOVSos0fGQoLNmpP1Ljj+Jik0B3JDz6xx9w=="


def _positive(number):
    if type(number) is not int or not 0 < number < 2**31:
        raise ValueError("expected a positive 32-bit integer")
    return number


def _postgres(folder, env):
    # Resolve the tarball directly, without executing any npm package scripts.
    npm = shutil.which("npm.cmd")
    if not npm:
        raise RuntimeError("npm.cmd is required")
    install_env = {k: os.environ[k] for k in ("USERPROFILE", "LOCALAPPDATA", "APPDATA")}
    result = subprocess.run(
        [npm, "pack", PG_PACKAGE, "--offline", "--ignore-scripts", "--logs-max=0",
         "--no-update-notifier", "--silent"], cwd=folder, env={**install_env, **env},
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW, timeout=60)
    if result.returncode:
        raise RuntimeError("prepare the offline PostgreSQL dependency with npm cache add " + PG_PACKAGE)
    archive, = folder.glob("*.tgz")
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha512").digest() != base64.b64decode(PG_SHA512):
            raise RuntimeError("unexpected PostgreSQL archive")
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:gz") as package:
            members = [m for m in package if m.isfile() and m.name.startswith("package/native/")]
            package.extractall(folder, members=members, filter="data")
    archive.unlink()
    return folder / "package/native/bin"


class Control:
    """Own one fresh cluster. A Java restart keeps its generation, a restore never does."""

    def __init__(self, root: Path, jar: Path, *, lease=5, deadline=18, capacity=100):
        self.root = root.resolve()
        self.jar = jar.resolve(strict=True)
        if any((path / ".git").exists() for path in [self.root, *self.root.parents]):
            raise ValueError("trial directory must be outside a repository")
        self.lease, self.deadline, self.capacity = map(_positive, (lease, deadline, capacity))
        self.port = 0
        self.process = None
        self.generation = None
        self.caller, self.worker, self._worker_b, self._handoff, self._password = (
            secrets.token_hex(32) for _ in range(5))

    def __enter__(self):
        self.root.mkdir(parents=True, exist_ok=True)
        self.folder = Path(tempfile.mkdtemp(prefix="OnceSeenControl-", dir=self.root))
        self._data = self.folder / "primary"
        self._env = {k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR", "PATH", "PATHEXT", "COMSPEC")}
        self._env.update(TEMP=str(self.folder), TMP=str(self.folder))
        try:
            self._bin = _postgres(self.folder, self._env)
            with socket.socket() as s:
                s.bind((HOST, 0))
                self.pg_port = s.getsockname()[1]
            secret = self.folder / "bootstrap"
            secret.write_text(self._password + "\n", encoding="ascii")
            try:
                self._pg("initdb", "-U", "experiment", "--pwfile=" + str(secret),
                         "--auth=scram-sha-256", "--encoding=UTF8", "--locale=C")
            finally:
                secret.unlink(missing_ok=True)
            # An offline copy before any Runs. Only used by the rollback drill.
            shutil.copytree(self._data, self.folder / "initial")
            self._start_pg()
            self.restart()
            return self
        except BaseException:
            self._close()
            raise

    def _pg(self, name, *args):
        # pg_ctl's server can inherit pipes. Never wait for server EOF here.
        subprocess.run([self._bin / (name + ".exe"), "-D", self._data, *args],
                       env=self._env, cwd=self.folder, creationflags=subprocess.CREATE_NO_WINDOW,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       timeout=45, check=True)

    def _start_pg(self):
        self._pg("pg_ctl", "-l", self.folder / "postgres.log", "-w", "-t", "30", "-o",
                 f"-h {HOST} -p {self.pg_port} -c max_connections=10 -c shared_buffers=16MB "
                 "-c log_min_error_statement=panic -c log_parameter_max_length_on_error=0", "start")
        self._identity = self._pg_identity()
        self.pg_pid = int(self._identity[0])
        self.generation = secrets.token_hex(16)

    def _pg_identity(self):
        # The first four lines bind PID, data directory, start time and port.
        return (self._data / "postmaster.pid").read_bytes().splitlines()[:4]

    def _stop_pg(self):
        if (self._data / "postmaster.pid").exists():
            if self.generation and self._identity != self._pg_identity():
                raise RuntimeError("postmaster identity changed")
            self._pg("pg_ctl", "-m", "fast", "-w", "-t", "30", "stop")
        self.generation = None

    def healthy(self):
        """Only probe a live process started here, never discover an existing server."""
        if not self.generation or not self.process or self.process.poll() is not None:
            return False
        http = HTTPConnection(HOST, self.port, timeout=3)
        try:
            if self._identity != self._pg_identity():
                return False
            http.request("GET", "/runs?limit=1", headers={"Authorization": "Bearer " + self.caller})
            reply = http.getresponse()
            return reply.status == 200 and isinstance(json.load(reply)["items"], list)
        except (OSError, HTTPException, ValueError, KeyError, TypeError):
            return False
        finally:
            http.close()

    def _stop_java(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            self.process.wait(timeout=10)
        for log in self.folder.glob("*.log"):
            data = log.read_bytes()
            if any(marker.encode() in data for marker in
                   (self.worker,self.caller,self._worker_b,self._handoff,self._password,
                    "长期记忆",r"\u957f\u671f\u8bb0\u5fc6","alpha.test","beta.test","Idempotency-Key")):
                self._log_alert = True

    def restart(self, *, capacity=None):
        if not self.generation or self._identity != self._pg_identity():
            raise RuntimeError("trial database unavailable")
        if capacity is not None:
            self.capacity = _positive(capacity)
        self._stop_java()
        env = dict(self._env, AF_DB_URL=f"jdbc:postgresql://{HOST}:{self.pg_port}/postgres",
                   AF_DB_USER="experiment", AF_DB_PASSWORD=self._password,
                   AF_CLIENT_KEY=self.caller, AF_WORKER_A_KEY=self.worker,
                   AF_WORKER_B_KEY=self._worker_b, AF_HANDOFF_KEY=self._handoff,
                   AF_WORKER_A_AGENT="onceseen-evidence", AF_WORKER_A_VERSION="1",
                   AF_ATTEMPT_LEASE_SECONDS=str(self.lease), AF_RUN_DEADLINE_SECONDS=str(self.deadline),
                   AF_MAX_ACTIVE_RUNS=str(self.capacity))
        command = ["java", "-Djava.io.tmpdir=" + str(self.folder), "-jar", self.jar,
                   "--spring.config.location=classpath:/application.properties",
                   "--spring.datasource.hikari.maximum-pool-size=4", f"--server.port={self.port}"]
        log = self.folder / "startup.log"
        with log.open("wb") as out:
            self.process = subprocess.Popen(command, cwd=self.folder, env=env, stdin=subprocess.DEVNULL,
                                            stdout=out, stderr=out, creationflags=subprocess.CREATE_NO_WINDOW)
        until = time.monotonic() + 45
        while self.process.poll() is None and time.monotonic() < until:
            startup = log.read_bytes()
            match = re.search(rb"Tomcat started on port (\d+)", startup)
            if match and b"Started Control in" in startup:
                self.port = int(match[1])
                if self.healthy():
                    return
            time.sleep(0.1)
        self._stop_java()
        raise RuntimeError("trial control failed readiness check")

    def _switch(self, name):
        self._stop_java()
        self._stop_pg()
        self._data = self.folder / name
        self._start_pg()
        self.restart()

    def restore_initial(self):
        self._switch("initial")

    def restore_latest(self):
        self._switch("primary")

    def __exit__(self, *exc):
        self._close()

    def _close(self):
        self._stop_java()
        self._stop_pg()
        if (self.folder.resolve(strict=True) != self.folder or self.folder.parent != self.root
                or any(self.folder.glob("*/postmaster.pid"))):
            raise RuntimeError("refusing to remove an unexpected or active cluster")
        for attempt in range(15):
            try:
                shutil.rmtree(self.folder)
                break
            except PermissionError:
                if attempt == 14:
                    raise
                time.sleep(0.2)
        if getattr(self,"_log_alert",False):
            raise RuntimeError("unexpected content in disposable control log")
