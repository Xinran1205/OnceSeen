"""Opt in with ONCESEEN_INSTALL_CYCLE=1 after building the regular directory bundle.

Use real Windows filesystem, registry, Shell links, stdio host and cleanup helper.
The only registration root is a fresh, disposable HKCU namespace, never a browser
key. No Chrome profile, Start menu, installed application or real data is used.
"""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4
import winreg

import pythoncom
import win32con
from win32com.shell import shell
import win32process

from onceseen import HOST_NAME, ORIGIN, install, transport
from test_packaged import DENIED, Port


BUNDLE = Path(__file__).resolve().parents[1] / ".local" / "dist" / "OnceSeen"


if os.getenv("ONCESEEN_INSTALL_CYCLE") == "1":
    class InstalledBundleTests(unittest.TestCase):
        def setUp(self):
            self.assertEqual((BUNDLE / ".onceseen-build").read_text("ascii").strip(), "installable")
            self.assertFalse((BUNDLE / "_internal" / "lab.flag").exists())
            self.root = Path(self.enterContext(tempfile.TemporaryDirectory())) / "合成 [安装]"
            self.target = self.root / "Programs" / install.PRODUCT
            self.menu = self.root / "Menu" / install.PRODUCT
            self.menu.parent.mkdir(parents=True)
            self.home = self.root / install.PRODUCT / "data"
            self.prefix = "Software\\OnceSeen-Cycle-" + uuid4().hex
            self.hosts = tuple(self.prefix + "\\" + key + "\\" + HOST_NAME for key in ("First", "Second"))
            self.enterContext(patch.object(install, "HOST_KEYS", self.hosts))
            self.enterContext(patch.object(install, "_locations", side_effect=AssertionError("system path")))
            # Fail before touching any key that isn't in this test's exact namespace.
            self.keys = [self.prefix, *(self.prefix + "\\" + k for k in ("First", "Second")), *self.hosts]

            def guard(original):
                def checked(hive, key, *args, **kwargs):
                    self.assertIn(hive, (win32con.HKEY_CURRENT_USER, winreg.HKEY_CURRENT_USER))
                    self.assertIn(key, self.keys)
                    return original(hive, key, *args, **kwargs)
                return checked

            # Do not replace the global registry module used by Windows APIs.
            registry = SimpleNamespace(**vars(winreg))
            registry.HKEY_LOCAL_MACHINE = winreg.HKEY_CURRENT_USER
            registry.OpenKey = guard(winreg.OpenKey)
            registry.DeleteKey = guard(winreg.DeleteKey)
            native = SimpleNamespace(**vars(install.win32api))
            native.RegCreateKeyEx = guard(install.win32api.RegCreateKeyEx)
            self.enterContext(patch.object(install, "winreg", registry))
            self.enterContext(patch.object(install, "win32api", native))
            self.assert_absent()
            self.addCleanup(self.reclaim)

        def assert_absent(self):
            with self.assertRaises(FileNotFoundError):
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, self.prefix):
                    self.fail("disposable registry namespace not empty")

        def reclaim(self):
            # Test failures must not leave registrations. This fallback can only
            # visit the exact five keys proven absent at startup.
            for key in reversed(self.keys):
                try:
                    winreg.DeleteKey(winreg.HKEY_CURRENT_USER, key)
                except FileNotFoundError:
                    pass

        def check_registration(self):
            path = self.target / install.MANIFEST
            for name in self.hosts:
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, name) as key:
                    self.assertEqual(winreg.QueryValueEx(key, ""), (str(path), winreg.REG_SZ))
            host = json.loads(path.read_text("utf-8"))
            self.assertEqual(host["allowed_origins"], [ORIGIN])
            self.assertEqual(host["type"], "stdio")
            self.assertEqual(host["name"], HOST_NAME)
            self.assertEqual(Path(host["path"]), self.target / install.EXE)
            for filename, args in install.SHORTCUTS.items():
                link = pythoncom.CoCreateInstance(shell.CLSID_ShellLink, None, pythoncom.CLSCTX_INPROC_SERVER,
                                                 shell.IID_IShellLink)
                link.QueryInterface(pythoncom.IID_IPersistFile).Load(str(self.menu / filename))
                self.assertEqual(Path(link.GetPath(0)[0]), self.target / install.EXE)
                self.assertEqual(link.GetArguments(), args)
            return host["path"]

        def drive_host(self, exe):
            env = {**os.environ, "LOCALAPPDATA": str(self.root)}
            for name in ("PYTHONPATH", "PYTHONHOME"):
                env.pop(name, None)
            options = dict(cwd=self.target, env=env, creationflags=subprocess.CREATE_NO_WINDOW)
            bad = subprocess.run([exe, "chrome-extension://" + "a" * 32 + "/"],
                                 input=b"", capture_output=True, timeout=10, **options)
            self.assertEqual((bad.returncode, bad.stdout, bad.stderr), (2, b"", b""))
            self.assertFalse(self.home.exists())
            started = time.perf_counter()
            with subprocess.Popen([exe, ORIGIN, "--parent-window=0"], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0, **options) as child:
                try:
                    port = Port(child)
                    self.assertEqual(port.send("hello", token="1" * 32), {"ok": True, "paired": False})
                    self.addCleanup(self.wait_for_exit)
                    elapsed = time.perf_counter() - started
                    peak = win32process.GetProcessMemoryInfo(child._handle)["PeakWorkingSetSize"]
                    # This bridge and its service are executing the installed image.
                    # Users can still reach the uninstaller during that time.
                    with patch.object(install, "_finish") as spawn:
                        with self.assertRaises(PermissionError):
                            install._uninstall(self.target, self.menu)
                        spawn.assert_not_called()
                    self.assertEqual(self.check_registration(), exe)
                    self.assertEqual(port.send("search", query="合成", period="all"), DENIED)
                    self.assertEqual(child.communicate(timeout=10), (b"", b""))
                    self.assertEqual(child.returncode, 0)
                finally:
                    if child.poll() is None:
                        child.kill()
                        child.wait(timeout=5)
            self.assertTrue((self.home / "writer.lock").exists())
            self.wait_for_exit()
            return elapsed, peak

        def wait_for_exit(self):
            # Also run on assertion failures before TemporaryDirectory cleanup.
            if not (self.home / "writer.lock").exists():
                return
            for _ in range(150):
                with transport.writer_guard(self.home) as free:
                    if free:
                        break
                time.sleep(0.1)
            self.assertTrue(free)
            time.sleep(0.25)

        def test_install_run_duplicate_uninstall(self):
            started = time.perf_counter()
            install._install(BUNDLE, self.target, self.menu)
            duration = time.perf_counter() - started
            exe = self.check_registration()
            receipt = self.target / install.RECEIPT
            before = install._digest(receipt)
            expected = {p.relative_to(BUNDLE): install._digest(p) for p in install._files(BUNDLE)
                        if p.name != ".onceseen-build"}
            actual = {p.relative_to(self.target): install._digest(p) for p in install._files(self.target)
                      if p.name not in (install.MANIFEST, install.RECEIPT)}
            self.assertEqual(actual, expected)
            with self.assertRaises(FileExistsError):
                install._install(BUNDLE, self.target, self.menu)
            self.assertEqual(install._digest(receipt), before)
            self.check_registration()
            elapsed, peak = self.drive_host(exe)
            retained = {p: install._digest(p) for p in install._files(self.home)}
            self.assertIn(self.home / "access.db", retained)
            self.assertIn(self.home / "articles.db", retained)
            started = time.perf_counter()
            # The test runner is outside the installation. Do not wait for it to exit.
            finish = install._finish
            with patch.object(install, "_finish", lambda root, digest, pid, **opts: finish(root, digest, "", **opts)):
                with install._uninstall(self.target, self.menu) as helper:
                    self.assertEqual(helper.wait(timeout=60), 0)
            self.assert_absent()
            self.assertFalse(self.menu.exists())
            self.assertFalse(self.target.exists())
            self.assertEqual(retained, {p: install._digest(p) for p in install._files(self.home)})
            print(f"regular bundle: {len(actual)} files, install {duration:.3f}s, "
                  f"spawn to hello {elapsed:.3f}s, bridge peak working set {peak} bytes, "
                  f"uninstall {time.perf_counter() - started:.3f}s")

        def test_second_registration_failure_rolls_back_both(self):
            publish = install._Registry.publish

            def fail_second(key, path):
                if key == self.hosts[-1]:
                    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, self.hosts[0]) as first:
                        self.assertEqual(winreg.QueryValueEx(first, ""), (str(path), winreg.REG_SZ))
                    raise PermissionError("synthetic failure")
                publish(key, path)

            with patch.object(install._Registry, "publish", fail_second):
                with self.assertRaisesRegex(PermissionError, "synthetic failure"):
                    install._install(BUNDLE, self.target, self.menu)
            self.assert_absent()
            self.assertFalse(self.menu.exists())
            self.assertFalse(self.target.exists())
            self.assertFalse(self.home.exists())

        def test_partial_shortcut_write_is_rolled_back(self):
            save = install._shortcut

            def interrupted_save(*args):
                save(*args)
                raise OSError("interrupted after shortcut write")

            with patch.object(install, "_shortcut", interrupted_save):
                with self.assertRaisesRegex(OSError, "interrupted after shortcut write"):
                    install._install(BUNDLE, self.target, self.menu)
            self.assert_absent()
            self.assertFalse(self.target.exists())
            self.assertFalse(self.menu.exists())

        def test_changed_host_does_not_remove_the_other_registration(self):
            install._install(BUNDLE, self.target, self.menu)
            self.check_registration()
            replaced, healthy = self.hosts
            manifest = self.target / install.MANIFEST
            install._Registry.publish(replaced, "other owner")
            with self.assertRaises(FileExistsError):
                install._uninstall(self.target, self.menu)
            for name, value in ((replaced, "other owner"), (healthy, str(manifest))):
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, name) as key:
                    self.assertEqual(winreg.QueryValueEx(key, ""), (value, winreg.REG_SZ))
            install._Registry.publish(replaced, manifest)
            self.check_registration()

        def test_helper_launch_failure_leaves_installation_usable(self):
            install._install(BUNDLE, self.target, self.menu)
            # First fail to start the helper, then abort with the helper already
            # running but before any registry changes. EOF must not authorize it.
            for operation in ("_finish", "_release"):
                with self.subTest(operation=operation):
                    with patch.object(install, operation, side_effect=PermissionError("blocked")):
                        with self.assertRaisesRegex(PermissionError, "blocked"):
                            install._uninstall(self.target, self.menu)
                    self.check_registration()
                    self.assertTrue((self.target / install.RECEIPT).is_file())
                    self.assertTrue((self.target / install.EXE).is_file())
