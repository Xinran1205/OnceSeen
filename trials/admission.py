"""Admission loss and restore drills. Observer data never repairs an application row."""
from contextlib import closing
from http.client import HTTPConnection
import json
import time

from compare import worker
from oracle import open_batch, require
from session import Step


def _observe(control, path, body=None, key=None):
    # The independent observer never calls the SDK or follows a redirect.
    headers = {"Authorization": "Bearer " + control.caller, "Content-Type": "application/json"}
    if key:
        headers["Idempotency-Key"] = key
    with closing(HTTPConnection("127.0.0.1", control.port, timeout=3)) as http:
        http.request("GET" if body is None else "POST", path, body, headers)
        with http.getresponse() as reply:
            if path.endswith("/cancel") and reply.status == 409:
                return None  # Deadline may have won. Read the actual receipt.
            require(reply.status == (202 if key else 200))
            return json.load(reply)


def _runs(control):
    page = _observe(control, "/runs?limit=100")
    require(page["nextCursor"] is None)
    rows = {item["id"]: item for item in page["items"]}
    require(len(rows) == len(page["items"]))
    return rows


def _settle(control, run):
    # Only a known ID from the observer's own receipt, never the newest listing.
    path = "/runs/" + run
    view = _observe(control, path)
    if view["state"] == "waiting" and view["attempt"] == 0:
        _observe(control, path + "/cancel", b"{}")
        view = _observe(control, path)
        until = time.monotonic() + 5
        while view["state"] == "waiting" and time.monotonic() < until:
            time.sleep(.1)
            view = _observe(control, path)
    require(view["id"] == run and view["attempt"] == 0)
    require(view["state"] == "cancelled" or
            (view["state"] == "failed" and view["recoveryFailure"] == "DEADLINE_EXCEEDED"))
    return view["state"]


def _entry(step):
    row, = [r for r in step.app.entries() if r["step"] == step.step]
    return row


def _begin(app, case, fault):
    p, c = app.proxy, app.control
    before = set(_runs(c))
    sent, forwarded = p.count("submit"), p.forwarded("submit")
    listed, gets = p.count("list"), p.count("get")
    step = Step(app, open_batch(case))
    started = time.monotonic()
    p.expect_submit(step.batch.text)
    if fault in ("before", "after"):
        p.inject("submit", fault)
    result = step.call("start", fault="crash" if fault == "crash" else "")
    if fault in ("before", "after"):
        require(p.wait_drop(1) and result["status"] == "unknown")
    else:
        require(result["status"] == ("crashed" if fault == "crash" else "capacity"))
    require(p.matched and p.status("submit") == {"before": None, "after": 202,
                                                "crash": 202, "capacity": 503}[fault])
    row = _entry(step)
    require(row["sdk"] and row["submit_key"] and not row["run"] and not row["used"])
    require(row["status"] == ("reserved" if fault == "crash" else result["status"]))
    require(step.call("start")["status"] == "duplicate")
    require(step.call("get")["status"] == "unknown")
    require(step.call("resume")["status"] == "frozen")
    require(p.count("get") == gets)
    require(p.count("submit") == sent+1 and p.forwarded("submit") == forwarded+(fault != "before"))
    observed = set(_runs(c))
    require(before <= observed and len(observed-before) == int(fault in ("after", "crash")))
    if fault == "after":
        require(observed-before == {p.fact["id"]})

    def report(label, posts, runs, calls=0, occupied=None):
        rows = _runs(c)
        new = rows.keys()-before
        require(before <= rows.keys() and len(new) == runs and app.calls == 0)
        if occupied:
            require(new == {occupied} and rows[occupied]["state"] == "waiting")
        else:
            require(all(rows[k]["state"] in ("succeeded", "failed", "cancelled") for k in new))
        row = _entry(step)
        require(p.count("list") == listed)
        if row["run"]:
            require(new == {row["run"]} and row["publication"] == rows[row["run"]]["publicationId"])
        else:
            require(not row["accepted"] and p.count("get") == gets)
        attempts = sum(rows[k]["attempt"] for k in new)
        require(attempts == calls and p.count("submit")-sent == posts)
        require(p.forwarded("submit")-forwarded == posts-(fault == "before"))
        print("drill", label, "sdk_posts", posts, "forwarded", p.forwarded("submit")-forwarded,
              "probe_posts", int(bool(occupied)), "runs", runs, "attempts", attempts, "calls", calls,
              "ms", round(1000*(time.monotonic()-started)), flush=True)

    return step, observed, report


def _resume(step, status):
    p = step.app.proxy
    p.expect_submit(step.batch.text)
    result = step.call("resume", confirmed=True)
    require(p.matched and p.same_submission and result["status"] == status)
    require(p.status("submit") == (409 if status == "conflict" else 202))
    require(_entry(step)["used"] == 1 and step.call("resume", confirmed=True)["status"] == "frozen")
    return result.get("run")


def _capacity(app, case):
    c = app.control
    conflict, original, conflict_report = _begin(app, case, "before")
    # One controlled, non-SDK protocol probe occupies the same key with a distinct
    # input string. No Worker is present. Leave the SDK file entirely untouched.
    saved = json.loads(conflict.sdk.read_bytes())
    request = saved["request"]
    text = request["input"]
    request["input"] = json.dumps(json.loads(text), sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    require(text != request["input"] and json.loads(text) == json.loads(request["input"]))
    occupied = _observe(c, "/runs", json.dumps(request).encode("ascii"), saved["key"])["id"]
    try:
        require(_resume(conflict, "conflict") is None)
        require(not _entry(conflict)["run"] and set(_runs(c)) == original | {occupied})
        conflict_report("conflict-409", 2, 1, occupied=occupied)
        full, observed, full_report = _begin(app, case, "capacity")
        require(observed == original | {occupied})
    finally:
        require(_settle(c, occupied) == "cancelled")
    run = _resume(full, "submitted")
    require(run not in observed and full.call("cancel")["status"] == "cancelled")
    full_report("capacity-503", 2, 1)


def admission(root, build, app, case):
    c, p = app.control, app.proxy
    with worker(root, build, app) as w:
        for fault in ("before", "after", "crash"):
            calls = w.calls
            step, observed, report = _begin(app, case, fault)
            run = _resume(step, "submitted")
            require((run in observed) == (fault != "before"))
            if fault == "after":
                require(run == p.fact["id"])
            view = step.call("wait")
            gets = p.count("get")
            require(view["status"] == "succeeded" and view["run"] == run and view["attempt"] == 1)
            require(view["worker"] == "A" and view["publication"] and view == step.call("get"))
            require(p.count("get") == gets+1 and w.calls == calls+1)
            require(step.decide(view) == "possible_match" and step.decide(view) == "expired")
            report("submit-"+fault, 2, 1, w.calls-calls)

    step, _, report = _begin(app, case, "before")
    step.sdk.write_bytes(step.sdk.read_bytes()[:-1])
    require(step.call("resume", confirmed=True)["status"] == "frozen" and not _entry(step)["used"])
    report("corrupt", 1, 0)

    step, _, report = _begin(app, case, "after")
    step.invalidate("revoke")
    require(step.call("resume", confirmed=True)["status"] == "expired" and not _entry(step)["used"])
    require(_settle(c, p.fact["id"]) == "cancelled")
    report("revoked", 1, 1)

    capacity = c.capacity
    try:
        if capacity != 1:
            c.restart(capacity=1)
        _capacity(app, case)
    finally:
        if c.capacity != capacity:
            c.restart(capacity=capacity)


def rollback(root, build, app, case):
    c = app.control
    step, observed, report = _begin(app, case, "after")
    port, generation, run = c.port, c.generation, app.proxy.fact["id"]
    try:
        c.restore_initial()
        require(c.port == port and c.generation != generation and not _runs(c))
        status = step.call("resume", confirmed=True)["status"]
        require(status == "frozen" or (status == "expired" and time.monotonic() >= step.until))
        # Even outside the display budget, the durable owner check must freeze reads.
        require(step.call("get")["status"] == "frozen" and not _runs(c))
    finally:
        c.restore_latest()
        require(c.port == port and c.generation != generation and set(_runs(c)) == observed)
        state = _settle(c, run)
    require(step.call("get")["status"] == "frozen")
    row = _entry(step)
    require(not row["used"] and not row["run"] and not row["accepted"])
    report("rollback-"+state, 1, 1)
