"""Grant, publish and cancellation drills against a fresh real control service."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import time

from compare import worker
from fleet import Worker
from oracle import open_batch, require
from session import Step


@contextmanager
def observe(app, case, label):
    p = app.proxy
    submits, sent = p.count("submit"), p.forwarded("submit")
    start = time.monotonic()
    step = Step(app, open_batch(case))
    yield step
    entry, = [e for e in app.entries() if e["step"] == step.step]
    require(entry["status"] in ("cancelled", "failed", "succeeded"))
    require(not entry["accepted"] and entry["run"] and app.calls == 0)
    require(p.count("submit")-submits == p.forwarded("submit")-sent == 1)
    print("drill", label, entry["status"], "attempts", entry["attempt"],
          "ms", round(1000*(time.monotonic()-start)), flush=True)


def submit(step):
    result = step.call("start")
    require(result["status"] == "submitted")
    return result["run"]


def registrations(root, build, app, case):
    c, p = app.control, app.proxy
    with observe(app, case, "registration") as step:
        submit(step)
        for version, status in (("2", 409), ("1", 200)):
            if version == "1":
                p.inject("register","after")
            claims = p.count("claim")
            with Worker(root,build,p.port,c.worker,version=version,caller=c.caller) as w:
                require(w.wait_exit() != 0)
            require(w.cleaned and not w.instance and w.calls == 0 and p.count("claim") == claims)
            require(p.status("register") == status)
            if version == "1":
                require(p.wait_drop(1))
            view = step.call("diagnose")
            require(view["status"] == "waiting" and view["attempt"] == 0)
            binding, = view["bindings"]
            require(binding["worker"] == "A" and binding["recent"] == int(version == "1"))
        step.invalidate("cancel")
        require(step.call("cancel")["status"] == "cancelled")

    with observe(app, case, "rejected") as step, worker(root,build,app) as w:
        require(step.call("start",bypass=True)["status"] == "submitted")
        result = step.call("wait")
        require(result["status"] == "failed" and result["attempt"] == 1 and w.calls == 1)
        require(result["failure"] == "REJECTED")


def disconnect(root, build, app, case):
    c, p = app.control, app.proxy
    for fault in ("claim","publish"):
        with observe(app, case, fault) as step:
            run = submit(step)
            p.inject(fault,"after")
            with Worker(root,build,p.port,c.worker,caller=c.caller) as w:
                w.ready()
                require(p.wait_drop(10) and w.wait_exit() != 0)
            require(w.cleaned and w.calls == int(fault == "publish") and p.fact["id"] == run)
            require(p.fact["attempt"] == 1)
            if fault == "claim":
                require(step.call("wait", timeout=.4)["status"] == "timeout")
                view = step.call("wait",timeout=c.deadline+5)
                require(view["status"] == "failed" and view["attempt"] == 1)
                require(view["recovery"] == "RETRY_NOT_ALLOWED")
            else:
                step.invalidate("lost_mapping")
                view = step.call("get")
                require(view["status"] == "succeeded" and view["worker"] == "A")
                require(view["publication"] and view["publication"] == p.fact["publicationId"])
                c.restart()
                require(view == step.call("get"))
            require("report" not in view and step.decide(view) == "expired")


def entered(w):
    until = time.monotonic() + 4
    while not w.calls and time.monotonic() < until:
        time.sleep(.02)
    require(w.calls == 1)


def cancellation(root, build, app, case):
    c, p = app.control, app.proxy
    with observe(app, case, "wait-expiry") as step:
        submit(step)
        require(step.call("wait", timeout=.4)["status"] == "timeout")
        view = step.call("wait",timeout=c.deadline+5)
        require(view["status"] == "failed" and view["attempt"] == 0
                and view["recovery"] == "DEADLINE_EXCEEDED")

    with observe(app, case, "cancel-reply") as step:
        submit(step)
        step.invalidate("cancel")
        p.inject("cancel", "after")
        require(step.call("cancel")["status"] == "pending" and p.wait_drop(1))
        view = step.call("get")
        require(view["status"] == "cancelled" and view["attempt"] == 0)

    with observe(app, case, "cancel-race") as step, ThreadPoolExecutor(1) as pool:
        submit(step)
        step.invalidate("cancel")
        p.hold_cancel = True
        pending = pool.submit(step.call, "cancel")
        try:
            require(p.cancel_held.wait(3))
            with worker(root,build,app,"barrier") as w:
                entered(w)
                p.forward_cancel.set()
                require(pending.result()["status"] == "pending" and p.status("cancel") == 409)
                w.release()
                late(step, w)
        finally:
            p.hold_cancel = False
            p.forward_cancel.set()

    class OperatorAbort(Exception):
        pass

    with observe(app, case, "revoke-abort") as step:
        try:
            with worker(root,build,app,"barrier") as w:
                submit(step)
                entered(w)
                keys = set(step.batch.mapping)
                step.invalidate("revoke")
                fresh = Step(app,open_batch(case))
                require(step.epoch != fresh.epoch and step.request != fresh.request)
                require(keys.isdisjoint(fresh.batch.mapping))
                require(step.call("resume",confirmed=True)["status"] == "expired")
                count = p.count("cancel")
                require(step.call("cancel")["status"] == "running" and count == p.count("cancel"))
                w.release()
                raise OperatorAbort
        except OperatorAbort:
            require(w.stopped and w.cleaned)
            require(fresh.decide(late(step, w)) == "pending")
    with worker(root,build,app) as w:
        before = p.count("submit")
        submit(fresh)
        require(fresh.decide(fresh.call("wait")) == "possible_match")
        require(p.count("submit") == before+1 and w.calls == 1)
        print("regrant fresh request 1 call",flush=True)


def late(step, w):
    view = step.call("wait")
    require(view["status"] == "succeeded" and view["attempt"] == w.calls == 1)
    require(view["publication"] and view == step.call("get") and "report" not in view)
    require(step.decide(view) == "expired" and step.call("start")["status"] == "expired")
    return view
