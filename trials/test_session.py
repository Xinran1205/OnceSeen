import concurrent.futures
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from uuid import uuid4

from application import claim, receipt, record
from evidence import AGENT, VERSION, evaluate
from oracle import fixed, open_batch
from session import Application, Step


class Sessions(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.app = Application(self.root)

    def new(self):
        return Step(self.app,open_batch(fixed("Q01","prefer")))

    def test_simultaneous_duplicate_then_reply_replayed(self):
        step = self.new()
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            replies = list(pool.map(step.call, ["start"]*4))
        self.assertEqual(sorted(x["status"] for x in replies), ["duplicate"]*3 + ["succeeded"])
        success = next(x for x in replies if "report" in x)
        self.assertEqual(step.decide(success), "possible_match")
        self.assertEqual(step.decide(success), "expired")
        self.assertEqual(self.app.calls,1)
        self.assertEqual(len(self.app.entries()),1)
        self.assertEqual(self.app.entries()[0]["accepted"],1)
        self.assertNotIn("长期记忆".encode(), (self.app.home / "steps.sqlite").read_bytes())

    def test_new_command_does_not_recover_old_authority(self):
        for reason in ("cancel","revoke","delete","replace","lost_mapping","timeout"):
            step = self.new()
            result = step.call("start")
            self.assertEqual(result["status"],"succeeded")
            step.invalidate(reason)
            self.assertIsNone(step.batch)
            self.assertEqual(step.decide(result),"expired")
            self.assertEqual(step.call("start")["status"],"expired")
            self.assertEqual(step.call("resume",confirmed=True)["status"],"expired")
        self.assertEqual(self.app.calls,6)
        self.assertFalse(any(row["accepted"] for row in self.app.entries()))

    def test_invalid_input_no_invocation_or_record(self):
        self.assertEqual(Step(self.app,None).call("start"),{"status":"empty"})
        for mutation in (lambda s: "{}",lambda s:s.replace('"within":true','"within":false'),
                         lambda s:s.replace("长期记忆","https://alpha.test"),lambda s:s.replace(
                             '"time":','"time":{},"time":')):
            step = self.new()
            step.batch.text = mutation(step.batch.text)
            with self.assertRaises(ValueError):
                step.call("start")
        invalid = self.new()
        invalid.invalidate("unauthorized")
        self.assertEqual(invalid.call("start")["status"],"expired")
        self.assertEqual(self.app.calls,0)
        self.assertEqual(self.app.entries(),[])

    def test_timeout_and_key_reuse_do_not_retry(self):
        step = self.new()
        reply = step.call("start")
        step.until = time.monotonic() - .01
        self.assertEqual(step.decide(reply),"expired")
        another = self.new()
        another.step = step.step
        self.assertEqual(another.call("start")["status"], "invalid")
        self.assertEqual(self.app.calls,1)

    def test_rejected_report_cannot_be_repaired_or_bypassed(self):
        step = self.new()
        bad = step.call("start",fault="reasons")
        self.assertEqual(step.decide(bad),"rejected")
        for status in ("pending","succeeded"):
            substituted = dict(status=status,report=evaluate(step.batch.text))
            self.assertEqual(step.decide(substituted),"pending")
        self.assertEqual(step.call("accept")["status"],"invalid")
        self.assertEqual(self.app.entries()[0]["accepted"],0)
        self.assertEqual(self.app.calls,1)

    def test_changed_envelope_or_replayed_step(self):
        a,b = self.new(),self.new()
        first,second = a.call("start"),b.call("start")
        for mutated in (None, {}, dict(first,status="pending"),dict(first,extra=True),second):
            self.assertEqual(a.decide(mutated),"pending")
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            outcomes = list(pool.map(a.decide,[first]*4))
        self.assertEqual(sorted(outcomes),["expired"]*3+["possible_match"])
        self.assertEqual(sum(row["accepted"] for row in self.app.entries()),1)

    def test_changed_authority_or_mapping(self):
        step = self.new()
        for flag in (1,"false",{}):
            self.assertEqual(step.call("resume",confirmed=flag)["status"],"frozen")
        step.batch.text = step.batch.text.replace('"prefer"','"require"')
        with self.assertRaises(ValueError):
            step.call("start")
        self.assertEqual(self.app.calls,0)
        step = self.new()
        reply = step.call("start")
        next(iter(step.batch.mapping.values()))["event"] = "v3"
        self.assertEqual(step.decide(reply),"expired")
        self.assertEqual(self.app.entries()[0]["accepted"],0)

    def test_missing_counter_stays_unknown(self):
        self.new().call("start")
        path = self.app.home / "calls"
        path.unlink()
        self.assertEqual(self.new().call("start")["status"],"invalid")
        self.assertFalse(path.exists())
        self.assertIsNone(self.app.calls)
        path.write_bytes(b"1?")
        self.assertEqual(self.new().call("start")["status"],"invalid")
        self.assertIsNone(self.app.calls)

    def test_unknown_direct_return_is_redacted(self):
        step = self.new()
        answer = step.call("start",fault="unknown_raw")
        self.assertEqual(answer["report"],{"state":"unconfirmed","rawReturn":None})
        self.assertEqual(step.decide(answer),"pending")

    def test_revoke_while_waiting_for_result(self):
        entered,release = Event(),Event()
        invoke = self.app.invoke

        def hold(cmd):
            answer = invoke(cmd)
            entered.set()
            self.assertTrue(release.wait(4))
            return answer

        step = self.new()
        self.app.invoke = hold
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            waiting = pool.submit(step.call,"start")
            try:
                self.assertTrue(entered.wait(4))
                step.invalidate("revoke")
            finally:
                release.set()
            answer = waiting.result()
        self.assertEqual(answer,{"status":"succeeded"})
        self.assertEqual(step.decide(answer),"expired")
        self.assertEqual(self.app.entries()[0]["accepted"],0)

    def test_revoke_during_readiness_check_stops_dispatch(self):
        entered,release = Event(),Event()

        def ready():
            entered.set()
            return release.wait(4)

        self.app.control = SimpleNamespace(generation="trial",caller="test",healthy=ready)
        self.app.proxy = SimpleNamespace(port=0)
        step = self.new()
        with concurrent.futures.ThreadPoolExecutor(1) as pool:
            waiting = pool.submit(step.call,"resume",confirmed=True)
            try:
                self.assertTrue(entered.wait(4))
                step.invalidate("revoke")
            finally:
                release.set()
            self.assertEqual(waiting.result(),{"status":"expired"})
        self.assertFalse(self.app.entries())


class LocalReceiptBoundary(unittest.TestCase):
    """Malformed response controls, never counted as platform delivery."""

    def setUp(self):
        self.db = sqlite3.connect(":memory:",isolation_level=None)
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        batch = open_batch(fixed("Q01","prefer"))
        self.step,run = uuid4().hex,str(uuid4())
        cmd = dict(route="platform",step=self.step,epoch=uuid4().hex,op="start",generation="trial",
                   token="test",port=0,request=batch.request,text=batch.text,until=time.monotonic()+5)
        self.assertIsNone(claim(self.db,cmd))
        record(self.db,self.step,run=run,status="submitted")
        self.row = self.db.execute("SELECT * FROM steps").fetchone()
        report = evaluate(batch.text)
        self.view = dict(id=run,state=report.pop("state"),agent=AGENT,version=VERSION,attempt=1,
                         worker="A",publicationId=str(uuid4()),result=report,failure=None)

    def observe(self, **changes):
        return receipt(self.db,self.step,self.row,dict(self.view,**changes))

    def test_unknown_or_contradictory_receipt(self):
        for change in (dict(id=str(uuid4())),dict(agent="other"),dict(version="2"),dict(worker="B"),
                       dict(state="future"),dict(attempt=True),dict(attempt=0,worker=None),
                       dict(publicationId=None),dict(publicationId="wrong"),dict(rawReturn=None),
                       dict(recoveryFailure="other"),dict(extra=True),dict(failure="oops"),
                       dict(result=None),dict(result={"body":1,"sources":[]}),
                       dict(state="failed",result=None,failure=" ",recoveryFailure="other"),
                       dict(state="unconfirmed",result=None)):
            with self.subTest(change=list(change)):
                self.assertEqual(self.observe(**change),{"status":"pending"})
        self.assertIsNone(self.db.execute("SELECT publication FROM steps").fetchone()[0])

    def test_late_or_mutated_publication_cannot_replace_record(self):
        ok = self.observe()
        self.assertEqual(ok["status"],"succeeded")
        for change in (dict(result=dict(self.view["result"],body="{}")),
                       dict(publicationId=str(uuid4())),
                       dict(state="running",result=None,publicationId=None)):
            self.assertEqual(self.observe(**change),{"status":"pending"})
        self.assertEqual(self.observe(),ok)

    def test_unknown_raw_is_redacted_even_on_replay(self):
        raw = dict(state="unconfirmed",result=None,rawReturn="do not echo")
        first = self.observe(**raw)
        self.assertEqual(first["report"],{"state":"unconfirmed","rawReturn":None})
        self.assertEqual(self.observe(**dict(raw,rawReturn="INSUFFICIENT")),{"status":"pending"})
