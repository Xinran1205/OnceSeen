"""Windows local transport. The trust boundary is the current Windows logon.

Chrome never supplies a transport role or a connection ID. The bridge and the
maintenance client use separate handshakes, on one fixed endpoint per home.
There is no application-level retry after a request has been written.
"""

import ctypes
import hashlib
import json
import math
import msvcrt
import os
import secrets
import struct
import subprocess
import threading
import time
from collections.abc import Callable
from contextlib import closing, contextmanager
from pathlib import Path

import pywintypes
import win32api
import win32con as con
import win32event as event
import win32file as file
import win32pipe as pipe
import win32security as security
import winerror


MAX_FRAME = 512 * 1024
_PROTOCOL = "onceseen.pipe/1"
_TIMEOUT = 10.0
_IDLE = 5.0
_CLIENTS = 8
_LENGTH = struct.Struct("<I")
_INVALID = (OSError, pywintypes.error, ValueError, RecursionError, EOFError)


def _identity(pid: int) -> tuple:
    with closing(win32api.OpenProcess(con.PROCESS_QUERY_LIMITED_INFORMATION, False, pid)) as process:
        with closing(security.OpenProcessToken(process, con.TOKEN_QUERY)) as token:
            user = security.GetTokenInformation(token, security.TokenUser)[0]
            groups = security.GetTokenInformation(token, security.TokenGroups)
            flag = con.SE_GROUP_LOGON_ID
            logon, = [sid for sid, attrs in groups if attrs & flag == flag]
            return user, logon


def _endpoint(home: Path) -> str:
    _, logon = _identity(os.getpid())
    scope = security.ConvertSidToStringSid(logon) + "|" + os.path.normcase(home.resolve())
    return r"\\.\pipe\OnceSeen-" + hashlib.sha256(scope.encode("utf-8")).hexdigest()


def _verify_peer(handle, *, server: bool):
    peer = pipe.GetNamedPipeServerProcessId if server else pipe.GetNamedPipeClientProcessId
    if _identity(peer(handle)) != _identity(os.getpid()):
        raise PermissionError("wrong Windows logon")


def _listener(name: str, *, first: bool):
    _, logon = _identity(os.getpid())
    acl = security.ACL()
    acl.AddAccessAllowedAce(security.ACL_REVISION, con.GENERIC_READ | con.GENERIC_WRITE, logon)
    attrs = pywintypes.SECURITY_ATTRIBUTES()
    attrs.SetSecurityDescriptorDacl(True, acl, False)
    flags = pipe.PIPE_ACCESS_DUPLEX | con.FILE_FLAG_OVERLAPPED
    if first:
        flags |= pipe.FILE_FLAG_FIRST_PIPE_INSTANCE
    return pipe.CreateNamedPipe(
        name, flags, pipe.PIPE_TYPE_BYTE | pipe.PIPE_REJECT_REMOTE_CLIENTS,
        _CLIENTS + 2, 65536, 65536, 0, attrs,
    )


@contextmanager
def _exclusive(home: Path, name: str):
    # Kernel ownership is released on crash. Never delete a lock file to steal a lock.
    home.mkdir(parents=True, exist_ok=True)
    try:
        handle = file.CreateFile(
            str(home / name), con.GENERIC_READ | con.GENERIC_WRITE, 0, None,
            con.OPEN_ALWAYS, con.FILE_ATTRIBUTE_NORMAL, None,
        )
    except pywintypes.error as exc:
        if exc.winerror != winerror.ERROR_SHARING_VIOLATION:
            raise
        yield False
    else:
        with closing(handle):
            yield True


def writer_guard(home: Path):
    """Non-blocking, cross-process ownership of this home's sole writer."""
    return _exclusive(home, "writer.lock")


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate field")
        result[key] = value
    return result


def _finite(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("invalid number")
    return number


def _encode(message: dict) -> bytes:
    if type(message) is not dict:
        raise ValueError("object required")
    body = json.dumps(message, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    if len(body) > MAX_FRAME:
        raise ValueError("frame too large")
    return _LENGTH.pack(len(body)) + body


def _frame(read) -> dict:
    header = read(_LENGTH.size)
    if len(header) != _LENGTH.size:
        raise EOFError
    size, = _LENGTH.unpack(header)
    if not 0 < size <= MAX_FRAME:
        raise ValueError("invalid frame length")
    body = read(size)
    if len(body) != size:
        raise EOFError
    value = json.loads(body.decode("utf-8"), object_pairs_hook=_unique,
                       parse_float=_finite, parse_constant=_finite)
    # Also reject isolated surrogates encoded as JSON escape sequences.
    _encode(value)
    return value


def _overlap():
    op = pywintypes.OVERLAPPED()
    op.hEvent = event.CreateEvent(None, True, False, None)
    return op


def _finish(handle, op, deadline):
    millis = event.INFINITE if deadline is None else max(0, int((deadline - time.monotonic()) * 1000))
    if event.WaitForSingleObject(op.hEvent, millis) == event.WAIT_TIMEOUT:
        # Do not release the buffer/OVERLAPPED until cancellation has completed.
        file.CancelIo(handle)
        try:
            file.GetOverlappedResult(handle, op, True)
        except pywintypes.error as exc:
            if exc.winerror != winerror.ERROR_OPERATION_ABORTED:
                raise
        raise TimeoutError("pipe timeout")
    return file.GetOverlappedResult(handle, op, True)


def _send(handle, message):
    data, op = _encode(message), _overlap()
    file.WriteFile(handle, data, op)
    if _finish(handle, op, time.monotonic() + _TIMEOUT) != len(data):
        raise EOFError


def _receive(handle, *, idle=False):
    deadline = time.monotonic() + _TIMEOUT

    def read(count):
        nonlocal deadline, idle
        result = bytearray()
        while len(result) < count:
            op = _overlap()
            _, buffer = file.ReadFile(handle, count - len(result), op)
            length = _finish(handle, op, None if idle else deadline)
            if not length:
                raise EOFError
            if idle:
                idle = False
                deadline = time.monotonic() + _TIMEOUT
            result.extend(buffer[:length])
        return bytes(result)

    return _frame(read)


def _validate(message):
    op = message.get("op") if isinstance(message, dict) else None
    if not isinstance(op, str) or not op or op.startswith("_"):
        raise ValueError("invalid operation")


def _session(handle, lock, handler):
    with closing(handle):
        connection = None
        try:
            _verify_peer(handle, server=False)
            hello = _receive(handle)
            role = hello.get("role")
            if role not in ("browser", "admin") or hello.get("protocol") != _PROTOCOL:
                return
            nonce = hello.get("nonce")
            if not isinstance(nonce, str) or len(nonce) != 32 or len(hello) != 3:
                return
            _send(handle, {"protocol": _PROTOCOL, "nonce": nonce})
            connection = role + ":" + secrets.token_hex(16)
            while True:
                message = _receive(handle, idle=True)
                _validate(message)
                with lock:
                    # A different operation may have held the writer past this
                    # caller's deadline. Drop queued work if the peer has gone.
                    pipe.PeekNamedPipe(handle, 0)
                    response = handler(connection, message)
                _send(handle, response)
                if role == "admin":
                    return
        except _INVALID:
            pass
        finally:
            if connection:
                with lock:
                    handler(connection, {"op": "_disconnect"})


def _accept(listener, workers):
    op = _overlap()
    if pipe.ConnectNamedPipe(listener, op) != winerror.ERROR_IO_PENDING:
        return
    idle_since = time.monotonic()
    while event.WaitForSingleObject(op.hEvent, 100) == event.WAIT_TIMEOUT:
        if any(worker.is_alive() for worker in workers):
            idle_since = time.monotonic()
        elif time.monotonic() - idle_since >= _IDLE:
            break
    _finish(listener, op, time.monotonic())


def serve(home: Path, handler: Callable[[str, dict], dict]) -> None:
    """Own the writer for the lifetime of all connections. Only dispatch is serialized."""
    with writer_guard(home) as acquired:
        if not acquired:
            return
        lock = threading.Lock()

        name = _endpoint(home)
        listener = _listener(name, first=True)
        workers = []
        try:
            while True:
                try:
                    _accept(listener, workers)
                except TimeoutError:
                    return
                except pywintypes.error as exc:
                    # A client can close between CreateNamedPipe and ConnectNamedPipe.
                    if exc.winerror not in (winerror.ERROR_NO_DATA, winerror.ERROR_BROKEN_PIPE):
                        raise
                    previous, listener = listener, _listener(name, first=False)
                    previous.Close()
                    continue
                # Keep the name continuously owned, including between short admin calls.
                previous, listener = listener, _listener(name, first=False)
                workers = [worker for worker in workers if worker.is_alive()]
                if len(workers) >= _CLIENTS:
                    previous.Close()
                    continue
                worker = threading.Thread(target=_session, args=(previous, lock, handler))
                workers.append(worker)
                worker.start()
        finally:
            listener.Close()
            for worker in workers:
                worker.join()


def _open(name: str):
    try:
        return file.CreateFile(
            name, con.GENERIC_READ | con.GENERIC_WRITE, 0, None, con.OPEN_EXISTING,
            con.FILE_FLAG_OVERLAPPED | con.SECURITY_SQOS_PRESENT | file.SECURITY_IDENTIFICATION, None,
        )
    except pywintypes.error as exc:
        if exc.winerror not in (winerror.ERROR_FILE_NOT_FOUND, winerror.ERROR_PIPE_BUSY):
            raise
        return None


def _connect(home, service_cmd):
    name = _endpoint(home)
    deadline = time.monotonic() + _TIMEOUT
    while time.monotonic() < deadline:
        handle = _open(name)
        if handle is not None:
            return handle
        with _exclusive(home, "startup.lock") as starter:
            if starter:
                with writer_guard(home) as free:
                    pass
                if free:
                    child = subprocess.Popen(
                        service_cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW,
                        env={**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"},
                    )
                    threading.Thread(target=child.wait, daemon=True).start()
                    while time.monotonic() < deadline and child.poll() is None:
                        handle = _open(name)
                        if handle is not None:
                            return handle
                        time.sleep(0.025)
                    raise ConnectionError("service startup failed")
        time.sleep(0.025)
    raise TimeoutError("service unavailable")


@contextmanager
def _channel(home, service_cmd, role):
    with closing(_connect(home, service_cmd)) as handle:
        _verify_peer(handle, server=True)
        nonce = secrets.token_hex(16)
        _send(handle, {"protocol": _PROTOCOL, "role": role, "nonce": nonce})
        if _receive(handle) != {"protocol": _PROTOCOL, "nonce": nonce}:
            raise ConnectionError("wrong transport version")
        yield handle


def request(home: Path, service_cmd: list[str], message: dict) -> dict:
    """One local maintenance operation. The handler still enforces the admin allowlist."""
    _validate(message)
    try:
        with _channel(home, service_cmd, "admin") as handle:
            _send(handle, message)
            return _receive(handle)
    except (pywintypes.error, EOFError):
        raise ConnectionError("maintenance response unavailable") from None


def _from_chrome(handle):
    # Chrome's stdio is synchronous. Only read bytes already buffered by the OS.
    source = msvcrt.get_osfhandle(0)
    deadline = None

    def read(count):
        nonlocal deadline
        result = bytearray()
        interval = 0.005
        while len(result) < count:
            if deadline is not None and time.monotonic() >= deadline:
                raise TimeoutError
            available = pipe.PeekNamedPipe(source, 0)[1]
            if not available:
                pipe.PeekNamedPipe(handle, 0)  # detect a terminated service while idle
                time.sleep(interval)
                interval = min(0.1, interval * 2)
                continue
            if deadline is None:
                deadline = time.monotonic() + _TIMEOUT
            block = os.read(0, min(available, count - len(result)))
            if not block:
                raise EOFError
            result.extend(block)
        return bytes(result)

    return _frame(read)


def _to_chrome(message):
    data = _encode(message)
    with closing(win32api.OpenThread(con.THREAD_TERMINATE, False, threading.get_native_id())) as thread:
        timer = threading.Timer(_TIMEOUT, ctypes.windll.kernel32.CancelSynchronousIo,
                                args=(ctypes.c_void_p(int(thread)),))
        timer.start()
        try:
            if os.write(1, data) != len(data):
                raise EOFError
        finally:
            timer.cancel()
            timer.join()


def bridge(home: Path, service_cmd: list[str], origin: str, expected_origin: str) -> None:
    """Run one Chrome native port until EOF or a protocol violation, with no diagnostics on stdout."""
    if not expected_origin or origin != expected_origin:
        return
    try:
        msvcrt.setmode(0, os.O_BINARY)
        msvcrt.setmode(1, os.O_BINARY)
        with _channel(home, service_cmd, "browser") as handle:
            while True:
                message = _from_chrome(handle)
                _validate(message)
                _send(handle, message)
                _to_chrome(_receive(handle))
    except _INVALID:
        return
