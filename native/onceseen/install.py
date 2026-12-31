"""Per-user installation for the Windows synthetic lab. No registry writes on import."""

import base64
import hashlib
import json
import msvcrt
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import winreg
from contextlib import ExitStack, closing, contextmanager

import pythoncom
import pywintypes
import win32api
import win32con
import win32file
import win32pipe
import winerror
from win32com.shell import shell, shellcon

from . import HOST_NAME, ORIGIN

PRODUCT = "OnceSeen-RecallLab"
TITLE = "曾见 · OnceSeen 合成试验"
EXE = "OnceSeen.exe"
MANIFEST = HOST_NAME + ".json"
RECEIPT = "install.json"
SHORTCUTS = {"曾见 · 合成试验维护.lnk": "--maintain", "卸载曾见 · 合成试验.lnk": "--uninstall"}
HOST_KEYS = tuple(
    rf"Software\{vendor}\NativeMessagingHosts\{HOST_NAME}"
    for vendor in (r"Google\Chrome", "Chromium")
)


def _parents(key):
    parts = key.split("\\")
    return ["\\".join(parts[:i]) for i in range(2, len(parts))]


class _Registry:
    """Claim only newly created HKCU keys. Never shadow an existing machine host."""

    @staticmethod
    def occupied(key):
        for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            for view in (winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY):
                try:
                    with winreg.OpenKey(hive, key, 0, winreg.KEY_READ | view):
                        return True
                except FileNotFoundError:
                    pass
        return False

    @staticmethod
    def create(key):
        handle, disposition = win32api.RegCreateKeyEx(
            win32con.HKEY_CURRENT_USER, key, samDesired=win32con.KEY_READ
        )
        handle.Close()
        return disposition == 1  # REG_CREATED_NEW_KEY

    @staticmethod
    def publish(key, path):
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_SET_VALUE) as handle:
            winreg.SetValueEx(handle, "", 0, winreg.REG_SZ, str(path))

    @staticmethod
    def removable(key, path, *, installed=False):
        try:
            rights = winreg.KEY_READ | (win32con.DELETE if installed else 0)
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, rights) as handle:
                subkeys, values, _ = winreg.QueryInfoKey(handle)
                if key not in HOST_KEYS:
                    return not (subkeys or values)  # Leave shared parents intact.
                # A failed registration may own a key it never published.
                if installed or subkeys or values:
                    if subkeys or values != 1 or winreg.EnumValue(handle, 0) != ("", str(path), winreg.REG_SZ):
                        raise FileExistsError("宿主注册已改变，保留原项。")
                return True
        except FileNotFoundError:
            return False

    @classmethod
    def release(cls, key, path):
        try:
            if cls.removable(key, path):
                winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key)
        except FileNotFoundError:
            pass


def _release(keys, manifest):
    # One changed key must not strand the other browser's temporary registration.
    allowed = {p for k in HOST_KEYS for p in [*_parents(k), k]}
    if not all(key in allowed for key in keys):
        raise ValueError("未知的注册位置。")
    errors = []
    for key in reversed(keys):
        try:
            _Registry.release(key, manifest)
        except Exception as exc:
            errors.append(exc)
    if errors:
        raise errors[0]


def _register(exe, manifest, origin):
    exe = Path(exe).resolve(strict=True)
    if not exe.is_file() or exe.name != EXE or origin != ORIGIN:
        raise ValueError("宿主或扩展身份不符。")
    if any(_Registry.occupied(key) for key in HOST_KEYS):
        raise FileExistsError("已有同名宿主。")
    created = []
    stream = manifest.open("x", encoding="utf-8")
    try:
        with stream:
            json.dump({"name": HOST_NAME, "description": TITLE, "path": str(exe),
                       "type": "stdio", "allowed_origins": [origin]}, stream)
        for key in HOST_KEYS:
            for parent in _parents(key):
                if _Registry.create(parent):
                    created.append(parent)
            if not _Registry.create(key):
                raise FileExistsError("已有同名宿主。")
            created.append(key)
            _Registry.publish(key, manifest)
        return created
    except BaseException:
        _release(created, manifest)
        manifest.unlink(missing_ok=True)
        raise


@contextmanager
def temporary_registration(exe_path, origin=ORIGIN):
    """For a dedicated test profile. Close the browser before leaving this scope."""
    with tempfile.TemporaryDirectory(prefix="OnceSeen-RecallLab-") as directory:
        manifest = Path(directory) / MANIFEST
        keys = _register(exe_path, manifest, origin)
        try:
            yield manifest
        finally:
            _release(keys, manifest)


def _locations():
    local = Path(shell.SHGetFolderPath(0, shellcon.CSIDL_LOCAL_APPDATA, None, 0))
    programs = Path(shell.SHGetFolderPath(0, shellcon.CSIDL_PROGRAMS, None, 0))
    return local / "Programs" / PRODUCT, programs / PRODUCT


def _shortcut(target, arguments, destination):
    link = pythoncom.CoCreateInstance(shell.CLSID_ShellLink, None, pythoncom.CLSCTX_INPROC_SERVER,
                                      shell.IID_IShellLink)
    link.SetPath(str(target))
    link.SetWorkingDirectory(str(target.parent))
    link.SetArguments(arguments)
    link.QueryInterface(pythoncom.IID_IPersistFile).Save(str(destination), 0)


def _digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _check_path(path):
    if path.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError("不处理链接或重解析点。")


def _files(root, *, installed_dirs=None):
    _check_path(root)
    entries = list(root.iterdir())
    if installed_dirs is not None:
        # Installation creates directories only to contain a receipt-listed file.
        # An additional empty subtree cannot be removed by the delayed helper.
        if not entries:
            raise ValueError("程序目录中有额外的空文件夹。")
        installed_dirs.append(root)
    for entry in entries:
        _check_path(entry)
        if entry.is_dir():
            yield from _files(entry, installed_dirs=installed_dirs)
        else:
            yield entry


def _check_bundle(source):
    if (source / "_internal" / "lab.flag").exists():
        raise ValueError("自动化测试包不可安装。")
    for path in (source / EXE, source / "_internal", source / "extension",
                 source / "extension" / "manifest.json"):
        _check_path(path)
    manifest = json.loads((source / "extension" / "manifest.json").read_text("utf-8"))
    public_key = base64.b64decode(manifest["key"], validate=True)
    # An unpacked extension needs the same stable identity after copying.
    extension_id = "".join(chr(97 + int(c, 16)) for c in hashlib.sha256(public_key).hexdigest()[:32])
    if f"chrome-extension://{extension_id}/" != ORIGIN:
        raise ValueError("包内扩展身份不符。")


def _install(source, target, menu):
    _check_bundle(source)
    if os.path.lexists(target) or os.path.lexists(menu):
        raise FileExistsError("已有安装或快捷方式。")
    manifest = target / MANIFEST
    installed = [manifest]
    with ExitStack() as undo:
        target.mkdir(parents=True, exist_ok=False)
        undo.callback(target.rmdir)
        menu.mkdir(exist_ok=False)
        undo.callback(menu.rmdir)

        def copy(entry):
            dest = target / entry.relative_to(source)
            directories = dest.relative_to(target).parts[:-1]
            folder = target
            for name in directories:
                folder /= name
                if not folder.exists():
                    folder.mkdir()
                    undo.callback(folder.rmdir)
                _check_path(folder)
            with entry.open("rb") as src, dest.open("xb") as out:
                undo.callback(dest.unlink, missing_ok=True)
                shutil.copyfileobj(src, out)
            installed.append(dest)

        copy(source / EXE)
        for name in ("_internal", "extension"):
            # Do not copy arbitrary files from the download directory or follow links.
            for entry in _files(source / name):
                copy(entry)
        for name, argument in SHORTCUTS.items():
            # COM may have written a partial .lnk by the time Save raises.
            link = menu / name
            link.touch(exist_ok=False)
            undo.callback(link.unlink, missing_ok=True)
            _shortcut(target / EXE, argument, link)
        keys = _register(target / EXE, manifest, ORIGIN)
        undo.callback(manifest.unlink, missing_ok=True)
        undo.callback(_release, keys, manifest)
        receipt = {
            "keys": keys,
            "links": {name: _digest(menu / name) for name in SHORTCUTS},
            "files": {str(p.relative_to(target)): _digest(p) for p in installed},
        }
        with (target / RECEIPT).open("x", encoding="utf-8") as out:
            undo.callback((target / RECEIPT).unlink, missing_ok=True)
            json.dump(receipt, out)
        undo.pop_all()


def _message(text, confirm=False):
    flags = (win32con.MB_YESNO | win32con.MB_DEFBUTTON2) if confirm else win32con.MB_OK
    return win32api.MessageBox(0, text, TITLE, flags) == win32con.IDYES


def install_ui():
    try:
        target, menu = _locations()
        if not _message("仅供合成文章试验。要为当前用户安装本机程序并登记 Chrome 和 Chromium 宿主吗？"
                        "\n安装不会更改浏览器设置。首次使用需另行加载扩展。", True):
            return 0
        _install(Path(sys.executable).parent, target, menu)
        _message("本机程序已安装。维护和卸载入口已加入开始菜单。"
                 "\n\n首次使用时，请在独立的 Chrome 测试配置中打开 chrome://extensions，启用开发者模式，"
                 "点击「加载已解压的扩展程序」并选择以下文件夹。\n" + str(target / "extension") +
                 "\n从工具栏打开曾见，核对配对码，再逐站授权。"
                 "\n\n若重装时保留了配对，请继续使用原 Chrome 测试配置和扩展，按提示确认站点权限。")
        return 0
    except FileExistsError:
        _message("检测到已有目录、快捷方式或同名宿主，不支持覆盖升级。请核对原安装。"
                 "\n若已安装并配对，请从原 Chrome 测试配置的工具栏打开曾见。")
    except Exception:
        _message("安装未完成，请核对目录权限、扩展身份与安装包。自动化测试包不可安装。")
    return 1


# Windows locks the running executable and its DLLs. A fixed, non-interactive
# helper waits for this process. No paths are interpolated into commands. It
# walks only the checked receipt, never recursively deletes an installation.
_FINISH = r"""
$ErrorActionPreference = 'Stop'
$root = $env:ONCESEEN_REMOVE_ROOT
$receipt = Join-Path $root 'install.json'
$authorized = $false
try {
    if ((Split-Path -Leaf $root) -ne 'OnceSeen-RecallLab') { throw 'root' }
    function Confirm-InstallPath($item) {
        if ((Get-Item -LiteralPath $item -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'linked path'
        }
    }
    function Get-InstallDigest($item) {
        $sha = [Security.Cryptography.SHA256]::Create()
        $stream = [IO.File]::OpenRead($item)
        try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose(); $sha.Dispose() }
    }
    function Confirm-InstallReceipt {
        Confirm-InstallPath $root
        Confirm-InstallPath $receipt
        if ((Get-InstallDigest $receipt) -ne $env:ONCESEEN_REMOVE_HASH) { throw 'receipt' }
    }
    if ($env:ONCESEEN_REMOVE_GATE -eq '1') {
        Confirm-InstallReceipt
        [Console]::OpenStandardOutput().WriteByte(1)
        if ([Console]::ReadLine() -ne 'remove') { exit 2 }
    }
    $authorized = $true
    if ($env:ONCESEEN_REMOVE_PID) {
        Wait-Process -Id ([int]$env:ONCESEEN_REMOVE_PID) -ErrorAction SilentlyContinue
    }
    Confirm-InstallReceipt
    $files = (Get-Content -LiteralPath $receipt -Raw -Encoding UTF8 | ConvertFrom-Json).files
    $dirs = @{}
    $paths = foreach ($file in $files.PSObject.Properties) {
        $path = [IO.Path]::GetFullPath((Join-Path $root $file.Name))
        if (!$path.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'scope' }
        $dir = Split-Path -Parent $path
        while ($dir -ne $root) {
            Confirm-InstallPath $dir
            $dirs[$dir] = $true
            $dir = Split-Path -Parent $dir
        }
        Confirm-InstallPath $path
        if ((Get-InstallDigest $path) -ne $file.Value) { throw 'changed' }
        $path
    }
    foreach ($path in $paths) { Remove-Item -LiteralPath $path -Force }
    foreach ($dir in ($dirs.Keys | Sort-Object Length -Descending)) { [IO.Directory]::Delete($dir) }
    Remove-Item -LiteralPath $receipt
    [IO.Directory]::Delete($root)
} catch {
    if ($authorized -and $env:ONCESEEN_REMOVE_PID) {
        (New-Object -ComObject WScript.Shell).Popup('部分程序文件未移除。请关闭浏览器并检查试验程序目录。', 0, 'OnceSeen', 48)
    }
    exit 1
}
"""


class _HelperUnavailable(OSError):
    pass


def _wait_ready(helper):
    # A process handle does not prove PowerShell can run the cleanup script.
    # Wait for its receipt check without blocking on a stalled or closed pipe.
    with helper.stdout as notice:
        handle = msvcrt.get_osfhandle(notice.fileno())
        deadline = time.monotonic() + 10
        try:
            while helper.poll() is None and time.monotonic() < deadline:
                if win32pipe.PeekNamedPipe(handle, 0)[1]:
                    if notice.read(1) == b"\x01":
                        return
                    break
                time.sleep(0.025)
        except pywintypes.error:
            pass
    raise _HelperUnavailable("卸载工具未就绪。")


def _finish(target, digest, pid, *, gate=False):
    system = Path(win32api.GetSystemDirectory())
    powershell = system / "WindowsPowerShell" / "v1.0" / "powershell.exe"
    helper = subprocess.Popen(
        [str(powershell), "-NoProfile", "-NonInteractive", "-Command", _FINISH],
        cwd=system, creationflags=subprocess.CREATE_NO_WINDOW,
        stdin=subprocess.PIPE if gate else subprocess.DEVNULL,
        stdout=subprocess.PIPE if gate else subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        env={**os.environ, "ONCESEEN_REMOVE_ROOT": str(target),
             "ONCESEEN_REMOVE_HASH": digest, "ONCESEEN_REMOVE_PID": str(pid),
             "ONCESEEN_REMOVE_GATE": "1" if gate else "0"},
    )
    if gate:
        try:
            _wait_ready(helper)
        except BaseException:
            helper.stdin.close()
            if helper.poll() is None:
                helper.kill()
            helper.wait(timeout=10)
            raise
    return helper


def _check_not_in_use(target, menu, files, directories):
    # DELETE access alone can succeed for mapped executables, even our own.
    # Inspect only same-name candidates, without reading any command lines.
    import win32process
    import win32ts

    for _, pid, name, _ in win32ts.WTSEnumerateProcesses():
        if pid == os.getpid() or not name or name.casefold() != EXE.casefold():
            continue
        with closing(win32api.OpenProcess(win32con.PROCESS_QUERY_LIMITED_INFORMATION, False, pid)) as process:
            if (target / EXE).samefile(win32process.GetModuleFileNameEx(process, 0)):
                raise PermissionError("已安装的程序仍在运行。")

    # Hash checks allow shared readers. Also test delete access before touching
    # either registration or shortcut. No delete-on-close flag, no file writes.
    share = win32con.FILE_SHARE_READ | win32con.FILE_SHARE_WRITE | win32con.FILE_SHARE_DELETE
    # FILE_FLAG_BACKUP_SEMANTICS permits opening directories with CreateFile.
    flags = win32file.FILE_FLAG_OPEN_REPARSE_POINT | win32con.FILE_FLAG_BACKUP_SEMANTICS
    paths = [*directories, menu, target / RECEIPT, *(target / f for f in files), *(menu / name for name in SHORTCUTS)]
    for path in paths:
        try:
            win32file.CreateFile(str(path), win32con.DELETE, share, None, win32con.OPEN_EXISTING, flags, None).Close()
        except pywintypes.error as error:
            if error.winerror != winerror.ERROR_SHARING_VIOLATION:
                raise
            raise PermissionError("安装文件、目录或快捷方式仍在使用。") from error


def _uninstall(target, menu):
    _check_path(target)
    _check_path(menu)
    receipt = target / RECEIPT
    _check_path(receipt)
    digest = _digest(receipt)
    owner = json.loads(receipt.read_text("utf-8"))
    # Build paths from our fixed locations, never from a supplied absolute path.
    directories = []
    actual = {str(p.relative_to(target)): _digest(p)
              for p in _files(target, installed_dirs=directories) if p != receipt}
    if (actual != owner["files"] or EXE not in actual or MANIFEST not in actual
            or not all(k in owner["keys"] for k in HOST_KEYS)):
        raise ValueError("程序目录或安装记录有变动。")
    for name in SHORTCUTS:
        _check_path(menu / name)
        if _digest(menu / name) != owner["links"][name]:
            raise ValueError("快捷方式已变动。")
    _check_not_in_use(target, menu, actual, directories)
    # Launch first so a missing or blocked helper cannot strand a working
    # installation without its registrations or maintenance shortcuts. EOF
    # without the explicit signal also prevents deletion on cancellation.
    helper = _finish(target, digest, os.getpid(), gate=True)
    try:
        with helper.stdin as signal:
            # Rollback and temporary registrations clean up each key independently.
            # A failed uninstall must first preserve the other, healthy browser.
            for key in HOST_KEYS:
                if not _Registry.removable(key, target / MANIFEST, installed=True):
                    raise FileNotFoundError("宿主注册缺失，保留其他入口。")
            _release(owner["keys"], target / MANIFEST)
            for name in SHORTCUTS:
                (menu / name).unlink()
            if not any(menu.iterdir()):
                menu.rmdir()
            signal.write(b"remove\n")
    except BaseException:
        helper.wait(timeout=10)
        raise
    return helper


def uninstall_ui():
    try:
        target, menu = _locations()
        if Path(sys.executable) != target / EXE:
            raise ValueError("请从已安装的程序卸载。")
        if not _message("卸载将移除试验程序、宿主注册和快捷方式，保留本机记录和配对。"
                        "\n\n若要重装，请保留原 Chrome 测试配置和扩展。移除扩展可能丢失配对凭据。"
                        "请在重装完成后再打开该配置。"
                        "\n\n若要一并清除记录和配对，请先选「否」，从开始菜单打开「曾见 · 合成试验维护」，"
                        "选择「解除配对并清空全部记录」。确认清理成功后，再移除扩展并重新卸载。"
                        "\n\n请关闭试验浏览器和维护窗口，等待 10 秒。确认卸载本机程序？", True):
            return 0
        # The installed shortcut starts in target. Release our own working
        # directory before checking for other processes holding it open.
        os.chdir(win32api.GetSystemDirectory())
        _uninstall(target, menu)
        return 0
    except _HelperUnavailable:
        _message("卸载工具未就绪，尚未移除程序、注册或维护入口。请检查 Windows PowerShell 和安装目录后重试。")
        return 1
    except PermissionError:
        _message("卸载未完成。请关闭试验浏览器和曾见维护窗口，等待 10 秒后重试。"
                 "若仍无法卸载，请检查文件占用和目录权限。")
        return 1
    except Exception:
        _message("卸载未完成。请检查安装目录、快捷方式和宿主注册是否变化。不会覆盖其他安装。")
        return 1
