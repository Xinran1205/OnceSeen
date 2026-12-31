"""Check the regular driver without starting Chrome, installing or locking a screen."""

from contextlib import redirect_stderr, redirect_stdout
import ctypes
from io import StringIO
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

import run_standard as driver


class ScreenProbeTests(unittest.TestCase):
    def test_only_current_session_level_one_has_a_lock_state(self):
        def flag(level=1, session=3, flags=0):
            # x64 WTSINFOEXW. Unrelated bytes must not influence the result.
            prefix = struct.pack("<I4xIIi", level, session, 0, flags)
            return driver.decode_lock(prefix, 3)

        self.assertEqual(flag(), "locked")
        self.assertEqual(flag(flags=1), "unlocked")
        for unknown in (flag(level=2), flag(session=4), flag(flags=-1), flag(flags=2),
                        driver.decode_lock(bytes(19), 3)):
            self.assertEqual(unknown, "unknown")

    def test_query_releases_short_and_full_buffers_without_reading_user_fields(self):
        api = MagicMock()
        buffer = ctypes.create_string_buffer(struct.pack("<I4xIIi", 1, 3, 0, 1) + b"omitted")

        def query(server, session, info, output, length):
            self.assertEqual((server, session, info), (None, driver.win32ts.WTS_CURRENT_SESSION, 25))
            ctypes.cast(output, ctypes.POINTER(ctypes.c_void_p))[0] = ctypes.addressof(buffer)
            ctypes.cast(length, ctypes.POINTER(ctypes.c_uint32))[0] = size
            return 1

        api.WTSQuerySessionInformationW.side_effect = query
        with (patch.object(driver.win32ts, "ProcessIdToSessionId", return_value=3),
              patch.object(ctypes.windll, "wtsapi32", api),
              patch.object(ctypes, "string_at", wraps=ctypes.string_at) as read):
            for size, expected in [(19, "unknown"), (ctypes.sizeof(buffer), "unlocked")]:
                self.assertEqual(driver.windows_lock(), expected)
            read.assert_called_once()
            self.assertEqual(read.call_args.args[1], 20)
            self.assertEqual(api.WTSFreeMemory.call_count, 2)

    def test_each_manual_step_needs_matching_system_and_browser_evidence(self):
        summary = {}
        with (patch.object(driver, "windows_lock", side_effect=[
                "unlocked", "unlocked", "locked", "locked", "locked", "unlocked", "unlocked"]),
              patch.object(driver.time, "sleep"), redirect_stderr(StringIO())):
            driver.observe_lock("lock_ready", "active", summary)
            driver.observe_lock("lock_hidden", "locked", summary)
            driver.observe_lock("lock_recovered", "idle", summary)
        self.assertEqual(summary["manual_lock"], {
            "lock_ready": {"windows": "unlocked", "chrome": "active"},
            "lock_hidden": {"windows": "locked", "chrome": "locked"},
            "lock_recovered": {"windows": "unlocked", "chrome": "idle"},
        })
        for system, browser in (("unknown", "locked"), ("unlocked", "locked"), ("locked", "active")):
            with patch.object(driver, "windows_lock", return_value=system), self.assertRaises(AssertionError):
                driver.observe_lock("lock_hidden", browser, {})

    def test_no_user_lock_is_not_a_pass(self):
        with (patch.object(driver, "windows_lock", return_value="unlocked"),
              patch.object(driver.time, "monotonic", side_effect=[0, 1000]),
              redirect_stderr(StringIO()), self.assertRaises(TimeoutError)):
            driver.observe_lock("lock_ready", "idle", {})

    def test_initial_lock_uninstalls_without_creating_or_hashing_a_store(self):
        local = Path(self.enterContext(tempfile.TemporaryDirectory()))

        def probe(mode, folder, extension, summary):
            self.assertEqual(mode, "probe")
            summary["idle"] = "locked"

        helper = MagicMock()
        helper.__enter__.return_value.wait.return_value = 0
        with (patch.object(driver, "browser", side_effect=probe),
              patch.object(driver, "wait_for_shutdown") as wait,
              patch.object(driver.install, "_install"),
              patch.object(driver.install, "_uninstall", return_value=helper) as uninstall,
              patch.object(driver.install._Registry, "occupied", return_value=False) as occupied,
              patch.object(driver.install, "_files") as files):
            summary = driver.run(local, False, "test", re_pair=True)
        uninstall.assert_called_once()
        self.assertEqual(occupied.call_count, len(driver.install.HOST_KEYS))
        wait.assert_not_called()
        files.assert_not_called()
        self.assertEqual(summary["outcome"], "locked_only")
        self.assertTrue(summary["probe_data_absent"] and summary["uninstall_verified"])
        self.assertFalse(summary["simulated_idle"])

    def test_locked_only_prints_results_and_exits_unsuccessfully(self):
        summary = {"outcome": "locked_only", "uninstall_verified": True}
        output = StringIO()
        with (patch.object(sys, "argv", ["run_standard.py"]),
              patch.object(driver, "run", return_value=summary),
              patch.object(Path, "read_text", return_value="installable"),
              patch.object(tempfile, "TemporaryDirectory"),
              redirect_stdout(output), self.assertRaises(SystemExit) as stopped):
            driver.main()
        self.assertEqual(json.loads(output.getvalue()), summary)
        self.assertNotIn(stopped.exception.code, (0, None))

    def test_manual_lock_rejects_simulation_and_comparison_before_installation(self):
        for other in ("--simulate-unlocked", "--compare-fulltext"):
            with (patch.object(sys, "argv", ["run_standard.py", "--manual-lock", other]),
                  patch.object(driver, "run") as run,
                  redirect_stderr(StringIO()), self.assertRaises(SystemExit) as stopped):
                driver.main()
            self.assertEqual(stopped.exception.code, 2)
            run.assert_not_called()
