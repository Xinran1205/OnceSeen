"""Synthetic comparison only. No platform imports are needed for Direct."""
from contextlib import contextmanager
import json
from pathlib import Path
from subprocess import TimeoutExpired
import tempfile
import time

from evidence import strict_loads, validate
from oracle import CASES, example, open_batch, read_cases, require
from session import Application, Step


CONTROLS = ("excluded","insufficient","instruction")
FAULTS = {"sources":"rejected","both":"rejected","reasons":"rejected",
          "overflow":"failed","exception":"failed","unknown_raw":"pending"}
LABELS = tuple(name+"-"+mode for name,mode in CASES) + CONTROLS + tuple(FAULTS)
STATES = ("empty","submitted","succeeded","unconfirmed","failed","cancelled","timeout",
          "expired","pending","waiting","running","frozen","conflict","duplicate","invalid","capacity")


def groups(cases):
    for case in cases:
        yield case.name + "-" + case.mode, open_batch(case), ""
    for label in CONTROLS:
        yield label, example(label), ""
    for fault in FAULTS:
        yield fault, open_batch(cases[1]), fault


def normalized(batch):
    if not batch:
        return None
    doc = validate(batch.text)
    del doc["request"]
    for item in doc["evidence"]:
        del item["key"]
    return doc


@contextmanager
def worker(root, build, app, fault="", version="1"):
    if build is None:
        yield app
        return
    from fleet import Worker
    c = app.control
    with Worker(root,build,app.proxy.port,c.worker,fault=fault,version=version,caller=c.caller) as w:
        require(app.digest == w.digest)
        w.ready()
        yield w
    require(w.stopped and w.cleaned)
    print("worker", fault or "ordinary", "peak_private_bytes", w.peak_bytes, flush=True)


def claims(batch, response):
    if response["status"] != "succeeded":
        return None
    report = response["report"]
    body = strict_loads(report["body"])
    require(isinstance(body,dict) and body.pop("request",None) == batch.request)
    order = {key:i for i,key in enumerate(batch.mapping)}

    def position(key):
        # list.index and dictionary lookup errors would quote a foreign key.
        require(isinstance(key,str) and key in order)
        return order[key]

    for item in body["checks"]:
        item["key"] = position(item["key"])
    return body, [position(key) for key in report["sources"]]


def missing(label):
    return dict(case=label,count=None,state="missing",ms=None,calls=None,verdict="missing")


def emit(route,row):
    print(route,json.dumps(row,separators=(",",":")),flush=True)


def measure(app, w, label, batch, fault, comparisons, row=None):
    if row is None:
        row = missing(label)
    row.update(count=len(batch.mapping) if batch else 0,state="unknown",verdict="pending")
    platform = app.control is not None
    start = time.monotonic()

    def observe(reply):
        status = reply.get("status") if isinstance(reply,dict) else None
        row["state"] = status if status in STATES else "unknown"
        require(status in STATES)
        return reply

    try:
        before = w.calls
        require(type(before) is int and before >= 0)
        step = Step(app, batch)
        if platform:
            submissions = app.proxy.count("submit")
            if batch:
                app.proxy.expect_submit(batch.text)
        response = observe(step.call("start",fault=fault))
        if not batch:
            require(response["status"] == "empty" and not app.entries())
            require(not platform or submissions == app.proxy.count("submit"))
        elif platform:
            require(app.proxy.count("submit") == submissions+1 and app.proxy.matched is True)
            require(response["status"] == "submitted")
            run = response["run"]
            response = observe(step.call("wait"))
            require(response.get("run") == run and response.get("attempt") == 1 and
                    response["worker"] == "A" and response["publication"])
        if batch:
            # A late terminal receipt is settlement only. Step drops its report.
            if getattr(step,"invalid",None) == "timeout":
                raise TimeoutError
            require(response["status"] in ("succeeded","unconfirmed","failed") and "report" in response)
        after = w.calls
        require(type(after) is int and after >= before)
        row["calls"] = after-before
        require(row["calls"] == int(bool(batch)))
        verdict = step.decide(response) if batch else "empty"
        if getattr(step,"invalid",None) == "timeout":
            raise TimeoutError
        require(verdict in ("empty","failed","pending","expired","rejected","possible_match","excluded","insufficient"))
        row["verdict"] = verdict
        row["ms"] = round((time.monotonic()-start)*1000)
        comparisons.append((normalized(batch), claims(batch, response)))
        if batch:
            expected = FAULTS.get(fault,batch.expected)
            state = {"failed":"failed","pending":"unconfirmed","insufficient":"unconfirmed"}.get(expected,"succeeded")
            require(row["state"] == state and row["verdict"] == expected)
            require(step.decide(response) not in ("excluded","possible_match"))
        return row
    except (TimeoutExpired,TimeoutError):
        row["state"] = "timeout"
        raise ValueError("trial measurement timed out") from None
    except Exception:
        # Never propagate a raw response, child command or input in diagnostics.
        raise ValueError("unverified trial measurement") from None
    finally:
        if row["ms"] is None:
            row["ms"] = round((time.monotonic()-start)*1000)
        emit(app.route,row)


def compare(root, cases, build=None, control=None, proxy=None, baseline=None):
    # Freeze the denominator before any startup, then stop on the first error.
    rows = [missing(label) for label in LABELS]
    comparisons = []
    try:
        plan = list(groups(cases))
        require(tuple(label for label,_,_ in plan) == LABELS)
        for row,(_,batch,_) in zip(rows,plan,strict=True):
            row["count"] = len(batch.mapping) if batch else 0
        app = Application(root,build,control,proxy)
        print("trial",app.trial,"rule",app.digest,flush=True)
        if baseline:
            require(cases == baseline["observations"] and baseline["rule"] == app.digest)
        ordinary = len(plan)-len(FAULTS) if build else len(plan)
        with worker(root,build,app) as primary:
            for i in range(ordinary):
                measure(app,primary,*plan[i],comparisons,rows[i])
        # Stop the ordinary worker before submitting the first platform fault.
        for i in range(ordinary,len(plan)):
            with worker(root,build,app,plan[i][2]) as w:
                measure(app,w,*plan[i],comparisons,rows[i])
    finally:
        for row in rows:
            if row["state"] == "missing":
                emit("platform" if build else "direct",row)
    entries = app.entries()
    require(len(entries) == len(rows)-1 and len(set(r["request"] for r in entries)) == len(entries))
    if build:
        require(len({r["run"] for r in entries}) == len(entries))
        require(len({r["publication"] for r in entries}) == len(entries))
        require(all(r["attempt"] == 1 and r["worker"] == "A" and r["submit_key"] for r in entries))
    else:
        require(not list(app.home.glob("*.sdk")))
    if baseline:
        require(comparisons == baseline["comparisons"])
        require(len(rows) == len(baseline["rows"]))
        for actual,expected in zip(rows,baseline["rows"],strict=True):
            require(all(actual[k] == expected[k] for k in ("case","count","verdict","calls","state")))
    print(app.route,"peak_ws",app.peak_ws,"app_bytes",
          sum(p.stat().st_size for p in app.home.iterdir() if p.is_file()),flush=True)
    return dict(rows=rows, observations=cases, rule=app.digest, comparisons=comparisons)


def direct(folder):
    with tempfile.TemporaryDirectory(prefix="OnceSeenDirect-") as trial:
        result = compare(Path(trial), read_cases(folder))
    require(not Path(trial).exists())
    return result
