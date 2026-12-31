"""Exercise the installed Tk maintenance UI on a disposable, non-input desktop."""

import ctypes
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing

import pythoncom
import pywintypes
import win32api
import win32con as con
import win32event
import win32gui as gui
import win32process
import win32service
from win32com.shell import shell

from onceseen import install


def _operate(desktop, pid, home, unpair):
    desktop.SetThreadDesktop()
    expected = ("解除本机配对、撤销所有站点许可并清空全部本机记录" if unpair
                else "清除主机 beta.test 的本机记录")

    def window(kind, title):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            try:
                handles = desktop.EnumDesktopWindows()
            except pywintypes.error as error:
                if error.winerror:
                    raise
                handles = ()
            for hwnd in handles:
                if (win32process.GetWindowThreadProcessId(hwnd)[1] == pid
                        and gui.GetClassName(hwnd) == kind and gui.GetWindowText(hwnd) == title
                        and gui.IsWindowVisible(hwnd) and gui.IsWindowEnabled(hwnd)):
                    return int(hwnd)
            time.sleep(0.03)
        raise TimeoutError(f"maintenance window not ready: {title}")

    def send(hwnd, message, key=0, value=0):
        if win32process.GetWindowThreadProcessId(hwnd)[1] != pid:
            raise RuntimeError("maintenance control changed owner")
        return gui.SendMessageTimeout(hwnd, message, key, value, con.SMTO_ABORTIFHUNG, 2000)[1]

    def confirm(choice):
        dialog = window("#32770", "确认清除")
        labels = []

        def read_label(child, _):
            if gui.GetClassName(child) == "Static":
                text = ctypes.create_unicode_buffer(512)
                send(child, con.WM_GETTEXT, len(text), ctypes.addressof(text))
                labels.append(text.value.replace("\r", ""))
            return True

        gui.EnumChildWindows(dialog, read_label, None)
        button = gui.GetDlgItem(dialog, choice)
        if (gui.GetWindow(dialog, con.GW_OWNER) != root
                or expected + "？\n\n此操作不可撤销。" not in labels
                or send(dialog, con.DM_GETDEFID) != (con.DC_HASDEFID << 16 | con.IDCANCEL)
                or gui.GetClassName(button) != "Button" or not gui.IsWindowEnabled(button)):
            raise RuntimeError("unexpected maintenance request")
        send(dialog, con.WM_COMMAND, choice, button)

    def key(code):
        # Address only Tk's client HWND. No SendInput, global focus changes or clipboard.
        gui.PostMessage(client, con.WM_KEYDOWN, code, 1)
        gui.PostMessage(client, con.WM_KEYUP, code, 0xC0000001)
        time.sleep(0.1)  # Tk handles focus traversal on its own event queue.

    def snapshot():
        return {p: install._digest(p) for p in install._files(home)}

    before = snapshot()
    title = "曾见 · 合成试验维护"
    root = window("TkTopLevel", title)
    client = gui.GetWindow(root, con.GW_CHILD)
    if gui.GetClassName(client) != "TkChild" or win32process.GetWindowThreadProcessId(client)[1] != pid:
        raise RuntimeError("unexpected maintenance form")
    # Wait for Tk's initial map/focus events before sending the first Tab.
    time.sleep(0.5)
    if unpair:
        for _ in range(5):  # Site, host field, dates, clear all, unpair.
            key(con.VK_TAB)
        key(con.VK_SPACE)
    else:
        for _ in range(2):  # Site selector, then host field.
            key(con.VK_TAB)
        for char in "beta.test":
            gui.PostMessage(client, con.WM_CHAR, ord(char), 1)
        time.sleep(0.1)
    for _ in range(2 if unpair else 5):  # Skip disabled date fields and reach the review button.
        key(con.VK_TAB)
    key(con.VK_SPACE)
    confirm(con.IDCANCEL)
    if window("TkTopLevel", title) != root or snapshot() != before:
        raise AssertionError("cancelled maintenance changed the window or store")
    key(con.VK_SPACE)
    confirm(con.IDOK)
    send(window("#32770", "已处理"), con.WM_CLOSE)


def drive_installed_maintenance(target: Path, menu: Path, local: Path, *, unpair=False):
    """Resolve the temporary menu link, never asking the shell to launch it globally."""
    home = local / install.PRODUCT / "data"
    if (local.parent != Path(__file__).resolve().parents[1] / ".local"
            or not re.fullmatch(r"standard-[a-z0-9_-]{8}", local.name)
            or target != local / "Programs" / install.PRODUCT or menu != local / "Menu" / install.PRODUCT
            or any(p.resolve(strict=True) != p for p in (home, target, menu))):
        raise RuntimeError("not an isolated installation")
    shortcut = menu / "曾见 · 合成试验维护.lnk"
    install._check_path(shortcut)
    link = pythoncom.CoCreateInstance(shell.CLSID_ShellLink, None, pythoncom.CLSCTX_INPROC_SERVER,
                                     shell.IID_IShellLink)
    link.QueryInterface(pythoncom.IID_IPersistFile).Load(str(shortcut))
    exe, args = link.GetPath(0)[0], link.GetArguments()
    if Path(exe) != target / install.EXE or args != "--maintain" or Path(link.GetWorkingDirectory()) != target:
        raise RuntimeError("unexpected maintenance link")
    install._check_path(Path(exe))
    info = win32process.STARTUPINFO()
    info.lpDesktop = "OnceSeenTest" + secrets.token_hex(16)
    rights = (con.DESKTOP_CREATEWINDOW | con.DESKTOP_ENUMERATE
              | con.DESKTOP_READOBJECTS | con.DESKTOP_WRITEOBJECTS)
    desktop = win32service.CreateDesktop(info.lpDesktop, 0, rights, None)
    try:
        process, thread, pid, _ = win32process.CreateProcess(
            exe, subprocess.list2cmdline([exe, args]), None, None, False, subprocess.CREATE_NO_WINDOW,
            {**os.environ, "LOCALAPPDATA": str(local)}, str(target), info)
        with closing(process), closing(thread), ThreadPoolExecutor(1) as worker:
            try:
                worker.submit(_operate, desktop, pid, home, unpair).result()
                if (win32event.WaitForSingleObject(process, 5000) != win32event.WAIT_OBJECT_0
                        or win32process.GetExitCodeProcess(process) != 0):
                    raise RuntimeError("maintenance did not exit cleanly")
            finally:
                if win32event.WaitForSingleObject(process, 0) != win32event.WAIT_OBJECT_0:
                    win32api.TerminateProcess(process, 1)
                    win32event.WaitForSingleObject(process, 3000)
    finally:
        desktop.CloseDesktop()
