"""Opt in with ONCESEEN_STANDARD_TESTS=1 after building the regular Windows bundle.

Only the copied program and a disposable child LOCALAPPDATA are used. This does
not install anything, register a host, open Chrome or switch the input desktop.
"""

import ctypes
import json
import os
import secrets
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from pathlib import Path

import pywintypes
import win32api
import win32con as con
import win32event
import win32gui
import win32pipe
import win32process
import win32service

from onceseen import transport

if __package__:
    from .test_packaged import DENIED, EPOCH, FULL, HOST, OK, PAGE, SECOND, TOKEN, FrozenHost
else:
    from test_packaged import DENIED, EPOCH, FULL, HOST, OK, PAGE, SECOND, TOKEN, FrozenHost


REGULAR = Path(__file__).resolve().parents[1] / ".local" / "dist" / "OnceSeen"


def _desktop_name(thread_id):
    desktop = win32service.GetThreadDesktop(thread_id)
    try:
        return win32service.GetUserObjectInformation(desktop, con.UOI_NAME)
    finally:
        desktop.Detach()  # GetThreadDesktop returns a borrowed handle.


def _reply(desktop, pid, code, approve):
    """On our non-input desktop, address one verified native MessageBox only."""
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        try:
            windows = desktop.EnumDesktopWindows()
        except pywintypes.error as exc:
            if exc.winerror:
                raise
            windows = ()  # no top-level window yet
        for dialog in windows:
            if win32process.GetWindowThreadProcessId(dialog)[1] != pid:
                continue
            if (win32gui.GetClassName(dialog) != "#32770"
                    or win32gui.GetWindowText(dialog) != "OnceSeen · 核对配对码"
                    or not win32gui.IsWindowVisible(dialog)):
                continue
            labels = []

            def inspect_label(child, unused):
                if (win32process.GetWindowThreadProcessId(child)[1] == pid
                        and win32gui.GetClassName(child) == "Static"):
                    buf = ctypes.create_unicode_buffer(512)
                    win32gui.SendMessageTimeout(child, con.WM_GETTEXT, len(buf), ctypes.addressof(buf),
                                                con.SMTO_ABORTIFHUNG, 1000)
                    labels.append(buf.value)
                return True

            win32gui.EnumChildWindows(dialog, inspect_label, None)
            if not any(f"请核对曾见扩展中的配对码\n\n{code}\n\n" in text.replace("\r", "")
                       for text in labels):
                raise AssertionError("native code and bridge code differ")
            choice = con.IDYES if approve else con.IDNO
            button = win32gui.GetDlgItem(dialog, choice)
            if (win32gui.GetClassName(button) != "Button" or not win32gui.IsWindowEnabled(button)
                    or win32gui.GetParent(button) != dialog or win32gui.GetDlgCtrlID(button) != choice
                    or win32process.GetWindowThreadProcessId(button)[1] != pid):
                raise AssertionError("unexpected pairing controls")
            # WM_COMMAND targets the checked application dialog, with its own
            # button's identifier and HWND. No system mouse/keyboard input.
            win32gui.SendMessageTimeout(dialog, con.WM_COMMAND, choice, button,
                                        con.SMTO_ABORTIFHUNG, 1000)
            return
        time.sleep(0.02)
    raise TimeoutError("no pairing prompt on the test desktop")


def service_pid(home):
    name = transport._endpoint(home)
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        probe = transport._open(name)
        if probe is not None:
            with closing(probe):
                return win32pipe.GetNamedPipeServerProcessId(probe)
        time.sleep(0.02)
    raise TimeoutError("test service unavailable")


def wait_idle_exit(process):
    if win32event.WaitForSingleObject(process, 12_000) != win32event.WAIT_OBJECT_0:
        win32api.TerminateProcess(process, 1)
        win32event.WaitForSingleObject(process, 3000)
        raise TimeoutError("isolated service did not exit after idle period")
    if win32process.GetExitCodeProcess(process) != 0:
        raise AssertionError("non-zero service exit code")


@contextmanager
def pairing_desktop(exe, home, env):
    """Keep the real native confirmation off the input desktop, including on failure."""
    name = "OnceSeenTest" + secrets.token_hex(16)
    rights = (con.DESKTOP_CREATEWINDOW | con.DESKTOP_ENUMERATE
              | con.DESKTOP_READOBJECTS | con.DESKTOP_WRITEOBJECTS)
    desktop = win32service.CreateDesktop(name, 0, rights, None)
    try:
        info = win32process.STARTUPINFO()
        info.lpDesktop = name
        command = subprocess.list2cmdline([str(exe), "--serve"])
        process, thread, pid, _ = win32process.CreateProcess(
            str(exe), command, None, None, False, subprocess.CREATE_NO_WINDOW,
            env, str(exe.parent), info)
        with closing(process), closing(thread), ThreadPoolExecutor(1) as ui:
            try:
                if service_pid(home) != pid:
                    raise AssertionError("unexpected service")
                ui.submit(desktop.SetThreadDesktop).result(timeout=3)
                if ui.submit(lambda: _desktop_name(win32api.GetCurrentThreadId())).result(timeout=3) != name:
                    raise AssertionError("unexpected desktop")

                def reply(code, approve):
                    if service_pid(home) != pid:
                        raise AssertionError("service changed")
                    ui.submit(_reply, desktop, pid, code, approve).result(timeout=8)

                yield reply
                wait_idle_exit(process)
            finally:
                if win32event.WaitForSingleObject(process, 0) != win32event.WAIT_OBJECT_0:
                    win32api.TerminateProcess(process, 1)
                    win32event.WaitForSingleObject(process, 3000)
    finally:
        desktop.CloseDesktop()


if os.getenv("ONCESEEN_STANDARD_TESTS") == "1":
    class StandardHostTests(FrozenHost):
        def setUp(self):
            self.assertEqual((REGULAR / ".onceseen-build").read_text("ascii").strip(), "installable")
            self.copy_host(REGULAR, lab=False)
            self.home = self.local / "OnceSeen-RecallLab" / "data"

        def test_on_demand_cold_start_and_rejection(self):
            started = time.perf_counter()
            with self.port() as port:
                self.assertEqual(port.send("hello", token=TOKEN), dict(ok=True, paired=False))
                elapsed = time.perf_counter() - started
                self.assertTrue((self.home / "access.db").is_file())
                rights = con.SYNCHRONIZE | con.PROCESS_QUERY_INFORMATION | con.PROCESS_VM_READ
                server = self.enterContext(closing(win32api.OpenProcess(
                    rights | con.PROCESS_TERMINATE, False, service_pid(self.home))))
                self.assertEqual(Path(win32process.GetModuleFileNameEx(server, 0)), self.exe)
                self.addCleanup(wait_idle_exit, server)
                with closing(win32api.OpenProcess(rights, False, port.process.pid)) as bridge:
                    print(json.dumps({
                        "cold_hello_ms": round(elapsed * 1000),
                        "bridge_working_set_bytes": win32process.GetProcessMemoryInfo(bridge)["WorkingSetSize"],
                        "service_working_set_bytes": win32process.GetProcessMemoryInfo(server)["WorkingSetSize"],
                    }), flush=True)
                self.assertEqual(port.send("status"), DENIED)
                self.assertEqual(port.send("bind", view=FULL, scope="*"), DENIED)

        @contextmanager
        def isolated_service(self):
            with pairing_desktop(self.exe, self.home, self.options["env"]) as reply:
                def answer(port, approve):
                    code = port.send("begin")["pairCode"]
                    self.assertRegex(code, r"^[0-9]{6}$")
                    reply(code, approve)
                    for _ in range(100):
                        result = port.send("confirm")
                        if "pairCode" not in result:
                            return result
                        time.sleep(0.01)
                    self.fail("pairing reply not received")

                yield answer

        def test_native_code_decline_approve_disconnect_and_clear(self):
            with self.isolated_service() as answer:
                with self.port() as first:
                    self.assertEqual(first.send("hello", token=TOKEN), dict(ok=True, paired=False))
                    self.assertEqual(answer(first, False), DENIED)
                    self.assertEqual(first.send("status"), DENIED)
                    self.assertEqual(answer(first, True), dict(ok=True, paired=True))
                    self.assertEqual(first.send("bind", view=FULL, scope="*"), OK)
                    self.assertEqual(first.send("grant", view=FULL, host=HOST, epoch=EPOCH), OK)
                    revision = first.send("status")["revision"]
                    self.assertEqual(first.send("observe", revision=revision, event="d" * 32, **PAGE), OK)
                    original = self.search(first, "记忆")
                    time.sleep(0.05)
                    self.assertEqual(first.send("observe", revision=revision, event="e" * 32,
                                                url="https://alpha.test/articles/18",
                                                title="另一篇", paragraphs=["灰鹭五八"]), OK)
                    outside = self.search(first, "灰鹭")
                    self.assertLess(original["at"], outside["at"])
                    old = self.search(first, "记忆")["key"]
                with self.port() as foreign:
                    self.assertEqual(foreign.send("hello", token=SECOND), dict(ok=True, paired=False))
                    self.assertEqual(foreign.send("status"), DENIED)
                    self.assertEqual(foreign.send("begin"), DENIED)

                # With all native browser ports closed, exercise only the local
                # maintenance protocol. No fallback launch outside the isolated env.
                action = dict(op="forget", start=original["at"], end=outside["at"])
                for approved in (False, True):
                    result = transport.request(self.home, [], {**action, "confirmed": approved})
                    self.assertEqual(result, OK if approved else DENIED)
                    with self.port() as again:
                        self.assertEqual(again.send("hello", token=TOKEN), dict(ok=True, paired=True))
                        self.assertEqual(again.send("bind", view=FULL, scope="*"), OK)
                        self.assertEqual(again.send("open", view=FULL, key=old), DENIED)
                        self.assertEqual(again.send("rebuild", view=FULL), OK)
                        cards = again.send("search", view=FULL, query="记忆", period="all")["result"]["cards"]
                        self.assertEqual(len(cards), 0 if approved else 1)
                        self.assertEqual(self.search(again, "灰鹭")["at"], outside["at"])

        def search(self, port, query):
            card, = port.send("search", view=FULL, query=query, period="all")["result"]["cards"]
            return card
