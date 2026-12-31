"""Invoke the zh-CN optional-host dialog of this trial's headless Chrome for Testing."""

import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import re
import shutil
import subprocess


LAB = Path(__file__).resolve().parents[1] / ".local" / "lab" / "OnceSeen"

# Get only the process identified by the test browser's CDP SystemInfo response.
PROCESS = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$p = [Diagnostics.Process]::GetProcessById([int]$env:TEST_BROWSER_PID)
if ($p.ProcessName -ne 'chrome' -or
    $p.MainModule.FileVersionInfo.ProductName -cne 'Google Chrome for Testing') {throw 'wrong browser'}
"""
INSPECT = PROCESS + r"""
$command = (Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -Property CommandLine).CommandLine
@{args=$command; threads=@($p.Threads.Id); started=$p.StartTime.ToFileTimeUtc().ToString()} |
    ConvertTo-Json -Compress
"""

# Never walk the desktop, focus another window, or synthesize system input. Require
# a native extension dialog with exactly one permission, not text from a web page.
INVOKE = PROCESS + r"""
if ($p.StartTime.ToFileTimeUtc().ToString() -ne $env:TEST_STARTED) {throw 'browser restarted'}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$all = [Windows.Automation.Condition]::TrueCondition
$title = '“OnceSeen · 曾见”请求获得更多权限。'
$permission = "读取和更改您在 $($env:TEST_HOST) 上的数据"
$button = if ($env:TEST_DECISION -ceq 'allow') {'允许'} else {'拒绝'}
$dialogs = @(foreach ($hwnd in ($env:TEST_HWND -split ',')) {
    $window = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$hwnd))
    if ($window.Current.ProcessId -ne $p.Id) {throw 'window changed owner'}
    $window.FindAll([Windows.Automation.TreeScope]::Children, $all) |
        Where-Object { $_.Current.ProcessId -eq $p.Id -and $_.Current.ClassName -ceq 'RootView' -and
                       $_.Current.Name -ceq $title }
})
if ($dialogs.Count -ne 1) {throw 'no unique extension prompt'}
$nodes = $dialogs[0].FindAll([Windows.Automation.TreeScope]::Descendants, $all)
$labels = @($nodes | Where-Object { $_.Current.ControlType -eq [Windows.Automation.ControlType]::Text })
$buttons = @($nodes | Where-Object { $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button })
if ($nodes.Current.ClassName -cnotcontains 'ExtensionInstallDialogView' -or
    $nodes.Current.ClassName -cnotcontains 'ExtensionPermissionsView' -or
    $labels.Count -ne 3 -or $labels.Current.Name -cnotcontains $title -or
    $labels.Current.Name -cnotcontains '该扩展程序想要：' -or $labels.Current.Name -cnotcontains $permission -or
    $buttons.Count -ne 2 -or $buttons.Current.Name -cnotcontains '允许' -or
    $buttons.Current.Name -cnotcontains '拒绝') {throw 'unexpected prompt contents'}
$choice = @($buttons | Where-Object { $_.Current.Name -ceq $button -and $_.Current.ProcessId -eq $p.Id })
if ($choice.Count -ne 1 -or !$choice[0].Current.IsEnabled -or $choice[0].Current.IsOffscreen) {
    throw 'choice unavailable'
}
$choice[0].GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
"""


def shell(program, **values):
    pwsh = shutil.which("pwsh.exe")
    if not pwsh:
        raise SystemExit("PowerShell 7 is required to inspect the synthetic Chrome prompt")
    result = subprocess.run(
        [pwsh, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", program],
        env={**os.environ, **values}, capture_output=True, encoding="utf-8", timeout=6,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode:
        raise SystemExit("Chrome for Testing or zh-CN permission prompt did not match the trial")
    return result.stdout


def browser_paths(command):
    parse = ctypes.windll.shell32.CommandLineToArgvW
    parse.restype = ctypes.POINTER(wintypes.LPWSTR)
    count = ctypes.c_int()
    argv = parse(command, ctypes.byref(count))
    if not argv:
        raise SystemExit("missing test browser arguments")
    try:
        args = argv[:count.value]
    finally:
        ctypes.windll.kernel32.LocalFree(argv)
    if "--headless" not in args or "--remote-debugging-pipe" not in args:
        raise SystemExit("a headless Playwright browser is required")
    (profile,) = [Path(a.split("=", 1)[1]) for a in args if a.startswith("--user-data-dir=")]
    (extension,) = [Path(a.split("=", 1)[1]) for a in args if a.startswith("--load-extension=")]
    if (profile.resolve(strict=True) != profile or extension.resolve(strict=True) != extension):
        raise SystemExit("expected an isolated Chrome installation")
    return profile, extension


def verify_profile(command):
    profile, extension = browser_paths(command)
    run = profile.parent
    if (run.parent != LAB or not re.fullmatch(r"ended-[a-z0-9_-]{8}", run.name)
            or profile != run / "profile" or extension != run / "extension"):
        raise SystemExit("not the isolated OnceSeen trial")


def windows(pid, threads):
    user = ctypes.windll.user32
    handles = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def collect(handle, _):
        owner = wintypes.DWORD()
        user.GetWindowThreadProcessId(wintypes.HWND(handle), ctypes.byref(owner))
        name = ctypes.create_unicode_buffer(128)
        if owner.value == pid and user.GetClassNameW(wintypes.HWND(handle), name, len(name)):
            if name.value == "Chrome_WidgetWin_1":
                handles.append(str(handle))
        return True

    for thread in threads:
        user.EnumThreadWindows(thread, collect, 0)
    if not handles:
        raise SystemExit("no Chrome window in test process")
    return ",".join(handles)


def choose_permission(pid, host, decision, verify=verify_profile):
    if host not in ("alpha.test", "beta.test") or decision not in ("allow", "deny"):
        raise ValueError("not a synthetic permission")
    process = json.loads(shell(INSPECT, TEST_BROWSER_PID=str(pid)))
    verify(process["args"])
    shell(INVOKE, TEST_BROWSER_PID=str(pid), TEST_STARTED=process["started"],
          TEST_HWND=windows(pid, process["threads"]), TEST_HOST=host, TEST_DECISION=decision)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("pid", type=int)
    parser.add_argument("host", choices=("alpha.test", "beta.test"))
    parser.add_argument("decision", choices=("allow", "deny"))
    args = parser.parse_args()
    choose_permission(args.pid, args.host, args.decision)


if __name__ == "__main__":
    main()
