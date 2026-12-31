"""Exercise staged files, shortcuts and delayed cleanup without registering a host."""

import json
import os
from pathlib import Path
import shutil
import tempfile
import time
import unittest
from contextlib import chdir, closing
from unittest.mock import patch

from drive_maintenance import drive_maintenance

import pythoncom
import win32con
import win32file
from win32com.shell import shell

from onceseen import HOST_NAME, ORIGIN, install, maintenance


class FakeRegistry:
    def __init__(self):
        self.entries = {r"Software\Google": None}

    def occupied(self, key):
        return key in self.entries

    def create(self, key):
        if key in self.entries:
            return False
        self.entries[key] = None
        return True

    def publish(self, key, path):
        self.entries[key] = str(path)

    def removable(self, key, path, *, installed=False):
        if key not in self.entries:
            return False
        if installed and self.entries[key] != str(path):
            raise FileExistsError
        return True

    def release(self, key, path):
        if any(k.startswith(key + "\\") for k in self.entries):
            return
        if self.entries[key] not in (None, str(path)):
            raise FileExistsError
        del self.entries[key]


class InstallTests(unittest.TestCase):
    def setUp(self):
        # No real key, browser profile, user data or Start menu is used here.
        self.registry = FakeRegistry()
        self.enterContext(patch.object(install, "_Registry", self.registry))
        self.initial = self.registry.entries.copy()
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory())) / "合成试验 [1]"
        self.source = self.base / "bundle"
        self.target = self.base / "programs" / install.PRODUCT
        self.menu = self.base / "menu" / install.PRODUCT
        self.menu.parent.mkdir(parents=True)
        (self.source / "_internal").mkdir(parents=True)
        (self.source / "_internal" / "runtime.dll").write_bytes(b"fake-runtime")
        (self.source / "extension").mkdir()
        manifest = Path(__file__).resolve().parents[1] / "extension" / "manifest.json"
        self.extension = self.source / "extension" / "manifest.json"
        self.extension.write_bytes(manifest.read_bytes())
        self.exe = self.source / install.EXE
        self.exe.write_bytes(b"not an executable")
        (self.source / "unrelated.txt").write_bytes(b"outside")

    def test_install_distinguishes_first_use_reinstall_and_existing_program(self):
        with (patch.object(install, "_locations", return_value=(self.target, self.menu)),
              patch.object(install.sys, "executable", str(self.exe)),
              patch.object(install.win32api, "MessageBox", return_value=win32con.IDNO) as box):
            self.assertEqual(install.install_ui(), 0)
            self.assertIn("合成文章试验", box.call_args.args[1])
            self.assertFalse(self.target.exists())
            self.assertFalse(self.menu.exists())
            self.assertEqual(self.registry.entries, self.initial)

            box.return_value = win32con.IDYES
            self.assertEqual(install.install_ui(), 0)
            instructions = box.call_args.args[1]
            self.assertIn("独立的 Chrome 测试配置", instructions)
            self.assertIn(str(self.target / "extension"), instructions)
            self.assertIn("核对配对码", instructions)
            self.assertIn("原 Chrome 测试配置和扩展", instructions)

            before = self.registry.entries.copy()
            self.assertEqual(install.install_ui(), 1)
            self.assertIn("不支持覆盖升级", box.call_args.args[1])
            self.assertIn("原 Chrome 测试配置", box.call_args.args[1])
            self.assertEqual(self.registry.entries, before)

    def test_declining_uninstall_preserves_program_maintenance_pairing_and_records(self):
        install._install(self.source, self.target, self.menu)
        (self.base / "data").write_bytes(b"synthetic pairing and records")
        before = {p: p.read_bytes() for p in install._files(self.base)}
        keys = self.registry.entries.copy()
        with (patch.object(install, "_locations", return_value=(self.target, self.menu)),
              patch.object(install.sys, "executable", str(self.target / install.EXE)),
              patch.object(install.win32api, "MessageBox", return_value=win32con.IDNO) as box,
              patch.object(install, "_uninstall") as remove):
            self.assertEqual(install.uninstall_ui(), 0)
            remove.assert_not_called()
        box.assert_called_once()
        _, text, _, flags = box.call_args.args
        self.assertEqual(flags, win32con.MB_YESNO | win32con.MB_DEFBUTTON2)
        self.assertIn("保留原 Chrome 测试配置和扩展", text)
        self.assertNotIn("先移除试验扩展", text)
        self.assertIn("先选「否」", text)
        self.assertIn("曾见 · 合成试验维护", text)
        self.assertLess(text.index("解除配对并清空全部记录"), text.index("再移除扩展"))
        self.assertEqual(self.registry.entries, keys)
        self.assertEqual({p: p.read_bytes() for p in install._files(self.base)}, before)

    def test_disposable_registration_restores_on_exception(self):
        with self.assertRaisesRegex(RuntimeError, "browser closed"):
            with install.temporary_registration(self.exe, ORIGIN) as path:
                host = json.loads(path.read_text("utf-8"))
                self.assertEqual(host["name"], HOST_NAME)
                self.assertEqual(host["type"], "stdio")
                self.assertEqual(host["path"], str(self.exe))
                self.assertEqual(host["allowed_origins"], [ORIGIN])
                for key in install.HOST_KEYS:
                    self.assertEqual(self.registry.entries[key], str(path))
                raise RuntimeError("browser closed")
        self.assertEqual(self.registry.entries, self.initial)
        self.assertFalse(path.exists())

    def test_collision_and_invalid_origin_do_not_change_machine(self):
        with self.assertRaises(ValueError), install.temporary_registration(self.exe, "*"):
            self.fail("unexpected origin")
        self.registry.entries[install.HOST_KEYS[-1]] = "existing"
        before = self.registry.entries.copy()
        with self.assertRaises(FileExistsError), install.temporary_registration(self.exe):
            self.fail("existing host overridden")
        self.assertEqual(self.registry.entries, before)

    def test_concurrent_change_is_preserved_during_release(self):
        with self.assertRaises(FileExistsError), install.temporary_registration(self.exe):
            self.registry.entries[install.HOST_KEYS[-1]] = "replacement"
        self.assertEqual(self.registry.entries[install.HOST_KEYS[-1]], "replacement")
        self.assertNotIn(install.HOST_KEYS[0], self.registry.entries)

    def test_failed_publication_rolls_back_staged_program_and_both_keys(self):
        with patch.object(self.registry, "publish", side_effect=[None, PermissionError()]):
            with self.assertRaises(PermissionError):
                install._install(self.source, self.target, self.menu)
        self.assertEqual(self.registry.entries, self.initial)
        self.assertFalse(self.target.exists())
        self.assertFalse(self.menu.exists())

    def test_lab_marker_and_mismatched_extension_refused(self):
        flag = self.source / "_internal" / "lab.flag"
        flag.touch()
        with self.assertRaises(ValueError):
            install._install(self.source, self.target, self.menu)
        flag.unlink()
        self.extension.write_text('{"key": "YQ=="}', encoding="utf-8")
        with self.assertRaises(ValueError):
            install._install(self.source, self.target, self.menu)
        self.assertFalse(self.target.exists())
        self.assertEqual(self.registry.entries, self.initial)

    def test_existing_install_or_menu_is_not_replaced(self):
        for existing in (self.menu, self.target):
            existing.mkdir(parents=True)
            original = existing / "old"
            original.write_bytes(b"preserve me")
            with self.assertRaises(FileExistsError):
                install._install(self.source, self.target, self.menu)
            self.assertEqual(original.read_bytes(), b"preserve me")
            original.unlink()
            existing.rmdir()
        self.assertEqual(self.registry.entries, self.initial)

    def test_changed_shortcut_or_extra_file_stops_uninstall(self):
        install._install(self.source, self.target, self.menu)
        before = self.registry.entries.copy()
        extra = self.target / "unrelated.txt"
        self.assertFalse(extra.exists())
        extra.write_bytes(b"preserve")
        with self.assertRaises(ValueError):
            install._uninstall(self.target, self.menu)
        self.assertEqual(extra.read_bytes(), b"preserve")
        extra.unlink()
        link = self.menu / next(iter(install.SHORTCUTS))
        link.write_bytes(b"replacement")
        with self.assertRaises(ValueError):
            install._uninstall(self.target, self.menu)
        self.assertEqual(link.read_bytes(), b"replacement")
        self.assertEqual(self.registry.entries, before)

    def test_unlisted_empty_directory_stops_uninstall(self):
        install._install(self.source, self.target, self.menu)
        keys = self.registry.entries.copy()
        extra = self.target / "_internal" / "extra" / "empty"
        extra.mkdir(parents=True)
        with patch.object(install, "_finish") as spawn:
            with self.assertRaises(ValueError):
                install._uninstall(self.target, self.menu)
            spawn.assert_not_called()
        self.assertTrue(extra.is_dir())
        self.assertEqual(self.registry.entries, keys)
        self.assertCountEqual([p.name for p in self.menu.iterdir()], install.SHORTCUTS)

    def test_busy_paths_keep_installation_intact_until_retry(self):
        install._install(self.source, self.target, self.menu)

        def snapshot():
            return {p: install._digest(p) for root in (self.target, self.menu) for p in install._files(root)}

        before, keys = snapshot(), self.registry.entries.copy()
        for blocked in (self.target / "_internal", self.target, self.menu,
                        self.target / "_internal" / "runtime.dll", self.target / install.RECEIPT,
                        self.menu / list(install.SHORTCUTS)[-1]):
            # Permit listing and hashing but deny deletion. Directories need
            # FILE_FLAG_BACKUP_SEMANTICS even when opened with ordinary access.
            handle = win32file.CreateFile(str(blocked), win32con.GENERIC_READ,
                                          win32con.FILE_SHARE_READ | win32con.FILE_SHARE_WRITE,
                                          None, win32con.OPEN_EXISTING, win32con.FILE_FLAG_BACKUP_SEMANTICS, None)
            with closing(handle), patch.object(install, "_finish") as spawn:
                with self.assertRaises(PermissionError):
                    install._uninstall(self.target, self.menu)
                spawn.assert_not_called()
                self.assertEqual(self.registry.entries, keys)
                self.assertEqual(snapshot(), before)
        finish = install._finish
        with patch.object(install, "_finish", lambda root, digest, pid, **opts: finish(root, digest, "", **opts)):
            with install._uninstall(self.target, self.menu) as helper:
                self.assertEqual(helper.wait(timeout=20), 0)
        self.assertEqual(self.registry.entries, self.initial)
        self.assertFalse(self.menu.exists())
        self.assertFalse(self.target.exists())

    def test_shortcuts_and_post_exit_cleanup_in_isolated_folder(self):
        independent = self.base / "data"
        independent.write_bytes(b"untouched")
        install._install(self.source, self.target, self.menu)
        for name, arg in install.SHORTCUTS.items():
            link = pythoncom.CoCreateInstance(shell.CLSID_ShellLink, None, pythoncom.CLSCTX_INPROC_SERVER,
                                              shell.IID_IShellLink)
            link.QueryInterface(pythoncom.IID_IPersistFile).Load(str(self.menu / name))
            self.assertEqual(link.GetArguments(), arg)
            self.assertEqual(Path(link.GetPath(0)[0]), self.target / install.EXE)
        # Like a Shell launch, start in the directory that must be removed.
        with (chdir(self.target), patch.object(install.sys, "executable", str(self.target / install.EXE)),
              patch.object(install, "_locations", return_value=(self.target, self.menu)),
              patch.object(install, "_message", return_value=True),
              patch.object(install, "_finish") as spawn):
            self.assertEqual(install.uninstall_ui(), 0)
            self.assertFalse(Path.cwd().is_relative_to(self.target))
        self.assertFalse(self.menu.exists())
        self.assertEqual(self.registry.entries, self.initial)
        root, digest, _ = spawn.call_args.args
        self.assertEqual(root, self.target)
        with install._finish(root, digest, "") as helper:
            self.assertEqual(helper.wait(timeout=20), 0)
        self.assertFalse(self.target.exists())
        self.assertEqual(independent.read_bytes(), b"untouched")
        self.assertTrue(self.exe.is_file())

    def test_changed_receipt_blocks_delayed_cleanup(self):
        install._install(self.source, self.target, self.menu)
        receipt = self.target / install.RECEIPT
        digest = install._digest(receipt)
        # A valid receipt at the ready signal cannot authorize a later change.
        with install._finish(self.target, digest, "", gate=True) as helper:
            receipt.write_text("{}", encoding="utf-8")
            with helper.stdin as signal:
                signal.write(b"remove\n")
            self.assertNotEqual(helper.wait(timeout=20), 0)
        self.assertTrue((self.target / install.EXE).is_file())
        with self.assertRaises(install._HelperUnavailable):
            install._finish(self.target, digest, "", gate=True)
        self.assertTrue((self.target / install.EXE).is_file())

    def test_helper_exits_before_ready_keeps_maintenance_and_registration(self):
        # Creating powershell.exe can succeed even if the command never runs.
        install._install(self.source, self.target, self.menu)
        keys = self.registry.entries.copy()
        with patch.object(install, "_FINISH", "exit 3"):
            with self.assertRaises(install._HelperUnavailable):
                with install._uninstall(self.target, self.menu) as helper:
                    helper.wait(timeout=10)
        self.assertEqual(self.registry.entries, keys)
        self.assertCountEqual([p.name for p in self.menu.iterdir()], install.SHORTCUTS)
        self.assertTrue((self.target / install.RECEIPT).is_file())

    def test_missing_host_preserves_other_host_and_maintenance(self):
        install._install(self.source, self.target, self.menu)
        del self.registry.entries[install.HOST_KEYS[0]]
        before = self.registry.entries.copy()
        with self.assertRaises(FileNotFoundError):
            install._uninstall(self.target, self.menu)
        self.assertEqual(self.registry.entries, before)
        self.assertCountEqual([p.name for p in self.menu.iterdir()], install.SHORTCUTS)
        self.assertTrue((self.target / install.EXE).is_file())


class MaintenanceTests(unittest.TestCase):
    def test_exact_host_and_inclusive_dates_use_next_local_midnight(self):
        action = maintenance._action
        self.assertEqual(action("host", "alpha.test", "", "")[0], {"op": "forget", "host": "alpha.test"})
        for host in ("", "test", "*.test", "https://alpha.test", "alpha.test:443", "alpha.test/foo"):
            with self.assertRaises(ValueError):
                action("host", host, "", "")
        for start, end in (("2026-12-03", "2026-12-01"),
                           ("2026-02-30", "2026-03-01"), ("2026-1-1", "2026-12-31")):
            with self.assertRaises(ValueError):
                action("dates", "", start, end)
        period, description = action("dates", "", "2026-12-03", "2026-12-04")
        self.assertIn("2026-12-04", description)
        for key, day in (("start", 3), ("end", 5)):
            instant = maintenance.datetime.fromtimestamp(period[key] / 1000)
            self.assertEqual(instant, maintenance.datetime(2026, 12, day))
        single, _ = action("dates", "", "2026-12-31", "2026-12-31")
        self.assertEqual(maintenance.datetime.fromtimestamp(single["start"] / 1000),
                         maintenance.datetime(2026, 12, 31))
        self.assertEqual(maintenance.datetime.fromtimestamp(single["end"] / 1000),
                         maintenance.datetime(2027, 1, 1))

    def test_unavailable_service_does_not_claim_success_or_retry(self):
        for result in (TimeoutError(), {}, {"ok": False}, {"ok": "true"}, None):
            with patch.object(maintenance.transport, "request", side_effect=[result]) as request:
                self.assertFalse(maintenance._send(Path.cwd(), ["test"], {"op": "unpair"}))
                request.assert_called_once()

    def test_real_hidden_window_requires_confirmation_before_every_action(self):
        # Drive Tk's actual radio buttons and confirmation path, with no desktop
        # interaction, browser, service, registry, or data directory.
        for mode, confirm in (("all", False), ("all", True), ("unpair", True)):
            with patch.object(maintenance.transport, "request", return_value={"ok": True}) as request:
                drive_maintenance(mode, confirm, Path("unused"), ["test"])
                if confirm:
                    payload = {"op": "unpair"} if mode == "unpair" else {"op": "forget", "all": True}
                    request.assert_called_once_with(Path("unused"), ["test"], {**payload, "confirmed": True})
                else:
                    request.assert_not_called()

    # Opt in after tools/build.ps1 -TestBuild. This test does not need Chrome.
    if os.getenv("ONCESEEN_PACKED_TESTS") == "1":
        def test_w02_select_one_day_with_packaged_service(self):
            from onceseen.service import Service

            bundle = Path(__file__).resolve().parents[1] / ".local" / "lab" / "OnceSeen"
            self.assertTrue((bundle / "_internal" / "lab.flag").is_file())
            base = Path(self.enterContext(tempfile.TemporaryDirectory()))
            exe = base / install.EXE
            shutil.copyfile(bundle / install.EXE, exe)
            shutil.copytree(bundle / "_internal", base / "_internal")
            self.assertTrue((base / "_internal" / "lab.flag").is_file())
            self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA": str(base / "fallback")}))
            home = base / "test-data"
            home.mkdir()
            (home / ".lab").touch()
            (home / "clock.txt").write_text("1798650000000", encoding="ascii")
            start = int(maintenance.datetime(2026, 12, 29).timestamp()) * 1000
            end = int(maintenance.datetime(2026, 12, 30).timestamp()) * 1000
            service = Service(home, lambda _: False)
            try:
                for i, stamp in enumerate([start - 1, start, end - 1, end]):
                    service.memory.remember(event=str(i), url="https://alpha.test/articles/3",
                                            at=stamp, title="Core", paragraphs=["Twin records"])
            finally:
                service.close()
            for confirm in (False, True):
                drive_maintenance("dates", confirm, home, [str(exe), "--serve"])
                if not confirm:
                    self.assertFalse((home / "writer.lock").exists())
                else:
                    for _ in range(150):
                        with maintenance.transport.writer_guard(home) as free:
                            if free:
                                break
                        time.sleep(0.1)
                    self.assertTrue(free)
                    time.sleep(0.25)  # allow the packaged executable to exit
                service = Service(home, lambda _: False)
                try:
                    service.memory.rebuild()
                    self.assertEqual([service.memory.valid(str(i)) for i in range(4)],
                                     [True, not confirm, not confirm, True])
                finally:
                    service.close()
