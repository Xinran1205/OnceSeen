import json
from pathlib import Path
import sqlite3
from contextlib import closing
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from control import Control
from run import settle


class ExitTests(unittest.TestCase):
    def test_controller_unavailable_during_abort(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "trial"
            app = root / "example"
            app.mkdir(parents=True)
            run, step = str(uuid4()), uuid4().hex
            with closing(sqlite3.connect(app/"steps.sqlite")) as db:
                db.execute("CREATE TABLE steps(step, run, publication, body)")
                db.execute("INSERT INTO steps VALUES(?,?,NULL,'private')",(step,run))
                db.execute("INSERT INTO steps VALUES(?,?,?,'private')",(uuid4().hex,str(uuid4()),"settled"))
                db.commit()
            (app/"test.sdk").write_text("never export")
            with patch("run.inventory",side_effect=ConnectionError("arbitrary text")):
                with self.assertRaisesRegex(RuntimeError, "reconciliation incomplete"):
                    with settle(root,None,None):
                        raise InterruptedError
            path, = root.parent.glob("OnceSeenPending-*/pending.json")
            self.assertEqual(json.loads(path.read_bytes()),dict(status="unknown", incomplete=False,
                unsettled=[], steps=[{"step":step,"run":run}]))
            self.assertEqual(list(path.parent.iterdir()),[path])

    def test_refused_cluster_cleanup_survives_outer_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            with tempfile.TemporaryDirectory(dir=tmp) as trial:
                control = Control(Path(trial).parent,Path(__file__))
                control.folder = control.root / "cluster"
                control.folder.mkdir()
                control._data = control.folder
                (control.folder/"postmaster.pid").write_bytes(b"changed")
                control.generation = "active"
                control._identity = [b"original"]
                with self.assertRaisesRegex(RuntimeError,"identity changed"):
                    control._close()
            self.assertTrue((control.folder/"postmaster.pid").is_file())
