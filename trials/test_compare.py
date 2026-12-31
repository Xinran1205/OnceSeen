"""Synthetic accounting controls only. No Worker or platform service."""
from contextlib import nullcontext, redirect_stdout
import io
import json
from pathlib import Path
from subprocess import TimeoutExpired
import tempfile
import traceback
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import compare
from evidence import evaluate
from oracle import CASES, fixed, open_batch


class Accounting(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.cases = [fixed(*case) for case in CASES]

    def interrupted(self, index, *, platform=False):
        out = io.StringIO()
        with redirect_stdout(out):
            try:
                compare.compare(self.root,self.cases,build=self.root if platform else None)
            except ValueError:
                diagnostic = traceback.format_exc()
            else:
                self.fail("incomplete measurement passed")
        self.assertNotIn("private-sentinel",out.getvalue()+diagnostic)
        prefix = "platform " if platform else "direct "
        rows = [json.loads(line.removeprefix(prefix)) for line in out.getvalue().splitlines()
                if line.startswith(prefix+"{")]
        self.assertEqual(len(rows),16)
        self.assertEqual(tuple(row["case"] for row in rows),compare.LABELS)
        for row in rows[index+1:]:
            self.assertEqual((row["state"],row["verdict"],row["calls"],row["ms"]),
                             ("missing","missing",None,None))
        if index >= 0:
            self.assertIsInstance(rows[index]["ms"],int)
            return rows[index]

    def test_lost_counter_never_becomes_zero(self):
        class LoseCounter(compare.Step):
            def call(self, *args, **kwargs):
                reply = super().call(*args,**kwargs)
                if self.batch:
                    (self.app.home/"calls").unlink()
                return reply

        with patch.object(compare,"Step",LoseCounter):
            row = self.interrupted(1)
        self.assertEqual((row["state"],row["verdict"],row["calls"]),("succeeded","pending",None))

    def test_missing_counter_before_start_blocks_dispatch(self):
        with patch.object(compare,"worker",return_value=nullcontext(SimpleNamespace(calls=None))), \
                patch.object(compare,"Step") as step:
            row = self.interrupted(0)
            step.assert_not_called()
        self.assertEqual((row["state"],row["calls"]),("unknown",None))

    def test_timeout_after_submit_leaves_full_denominator(self):
        proxy = Mock(matched=True)
        proxy.count.side_effect = (0,0,0,1)
        app = SimpleNamespace(route="platform",control=object(),proxy=proxy,trial="test",
                              digest="test",entries=lambda:[])
        with patch.object(compare,"worker",return_value=nullcontext(SimpleNamespace(calls=0))), \
                patch.object(compare,"Application",return_value=app), patch.object(compare,"Step") as step:
            step.return_value.call.side_effect = ({"status":"empty"},{"status":"submitted","run":"trial"},
                                                  {"status":"timeout"})
            row = self.interrupted(1,platform=True)
            self.assertEqual(step.return_value.call.call_count,3)
            step.return_value.decide.assert_not_called()
        self.assertEqual((row["state"],row["verdict"],row["calls"]),("timeout","pending",None))

    def test_process_timeout_or_unknown_status_cannot_echo_input(self):
        for failure,state in ((TimeoutExpired("private-sentinel",1),"timeout"),
                              ({"status":"private-sentinel"},"unknown")):
            with self.subTest(state=state),patch.object(compare,"Step") as step:
                step.return_value.call.side_effect = [failure]
                row = self.interrupted(0)
                self.assertEqual((row["state"],row["calls"]),(state,None))

    def test_late_success_only_settles_original_delivery(self):
        with patch.object(compare,"Step") as step:
            empty = Mock(invalid=None)
            empty.call.return_value = {"status":"empty"}
            expired = Mock(invalid="timeout")
            expired.call.return_value = {"status":"succeeded"}
            step.side_effect = (empty,expired)
            row = self.interrupted(1)
            expired.decide.assert_not_called()
        self.assertEqual((row["state"],row["verdict"],row["calls"]),("timeout","pending",None))

    def test_foreign_citation_never_in_error(self):
        for source in (False,True):
            batch = open_batch(self.cases[1])
            report = evaluate(batch.text)
            if source:
                report["sources"][0] = "private-sentinel"
            else:
                body = json.loads(report["body"])
                body["checks"][0]["key"] = "private-sentinel"
                report["body"] = json.dumps(body)
            with self.assertRaises(ValueError) as caught:
                compare.claims(batch,dict(status="succeeded",report=report))
            self.assertNotIn("private-sentinel",str(caught.exception))

    def test_incomplete_plan_never_starts_trial(self):
        self.cases.pop()
        with patch.object(compare,"Application") as app:
            self.interrupted(-1)
            app.assert_not_called()
