"""The driver must only retire the store it created."""
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

from run_browser import retire


class ReplayExit(unittest.TestCase):
    def setUp(self):
        parent = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.home, self.destination = parent/"data", parent/"retired"
        self.home.mkdir()
        self.identity = self.home.stat()
        (self.home / ".lab").touch()

    def test_busy_clock_keeps_previous_tick_until_atomic_replacement(self):
        tick = self.home / "clock.txt"
        tick.write_text("1000", encoding="ascii")
        script = """
            import {setClock} from './tests/scenarios.mjs'
            console.log(await setClock(process.argv[1], 2000))
        """
        with tick.open("r", encoding="ascii") as reader:
            process = self.enterContext(subprocess.Popen(
                ["node", "--input-type=module", "-e", script, str(self.home)],
                cwd=Path(__file__).resolve().parents[1], stdout=subprocess.PIPE, text=True))
            deadline = time.monotonic() + 5
            while not (self.home / "clock.next").exists():
                self.assertIsNone(process.poll())
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.005)
            time.sleep(0.05)
            self.assertEqual(reader.read(), "1000")
            self.assertEqual(tick.read_text(encoding="ascii"), "1000")
        retries, _ = process.communicate(timeout=5)
        self.assertEqual(process.returncode, 0)
        self.assertGreater(int(retries), 0)
        self.assertEqual(tick.read_text(encoding="ascii"), "2000")
        self.assertFalse((self.home / "clock.next").exists())

    def test_busy_after_unlock_rechecks_writer_before_move(self):
        busy = PermissionError()
        busy.winerror = 32
        with (patch("run_browser.wait_for_shutdown") as wait,
              patch.object(Path,"rename",side_effect=[busy,None]) as rename):
            retire(self.home,self.destination,self.identity)
        self.assertEqual((wait.call_count,rename.call_count),(2,2))

    def test_store_replaced_while_waiting(self):
        def replace(home):
            home.rename(home.parent / "old")
            home.mkdir()
            (home / ".lab").touch()

        with patch("run_browser.wait_for_shutdown",side_effect=replace), self.assertRaises(RuntimeError):
            retire(self.home,self.destination,self.identity)
        self.assertFalse(self.destination.exists())
        self.assertTrue(self.home.is_dir())

    def test_no_overwrite_or_move_without_marker(self):
        self.destination.mkdir()
        with self.assertRaises(RuntimeError):
            retire(self.home,self.destination,self.identity)
        (self.home / ".lab").unlink()
        with self.assertRaises(RuntimeError):
            retire(self.home,self.destination.parent/"other",self.identity)
        self.assertTrue(self.home.is_dir())
