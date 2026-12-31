"""One command per process. This directory contains only the app and the shared rule."""
import hashlib
import importlib.util
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
from uuid import UUID

# -I removes user imports. This directory is a fresh, private copy made by the driver.
if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
from evidence import AGENT, VERSION, distort, dumps, evaluate, strict_loads, validate


def digest(data):
    return hashlib.sha256(data).hexdigest()


def ensure(ok):
    if not ok:
        raise ValueError("invalid experiment command")


def record(db, step, **values):
    fields = ", ".join(f"{key}=?" for key in values)
    db.execute(f"UPDATE steps SET {fields} WHERE step=?", (*values.values(), step))


def claim(db, cmd):
    # One durable reservation per experiment and step, even across application restarts.
    route, step, request = cmd["route"], cmd["step"], cmd["request"]
    ensure(route in ("platform","direct"))
    for value in (step,request,cmd["epoch"]):
        ensure(isinstance(value,str) and re.fullmatch("[0-9a-f]{32}",value))
    db.execute("""CREATE TABLE IF NOT EXISTS steps (
        step TEXT PRIMARY KEY, request TEXT UNIQUE NOT NULL, route TEXT, epoch TEXT, owner TEXT,
        status TEXT, used INTEGER DEFAULT 0, accepted INTEGER DEFAULT 0,
        sdk TEXT, submit_key TEXT, run TEXT, attempt INTEGER, worker TEXT, publication TEXT,
        reply_digest TEXT, publication_digest TEXT
    )""")
    if cmd["op"] == "start":
        # The bypass probe is a fixed invalid message in a separate trial, never an arbitrary payload.
        if cmd.get("bypass"):
            ensure(cmd["text"] == "{}" and route == "platform")
        else:
            ensure(validate(cmd["text"])["request"] == request)
        if time.monotonic() >= cmd["until"]:
            return {"status":"expired"}
        result = db.execute("""INSERT OR IGNORE INTO steps(step,request,route,epoch,owner,status)
            VALUES(?,?,?,?,?,?)""",(step,request,route,cmd["epoch"],owner(cmd),"reserved"))
        if result.rowcount == 1:
            return None
    row = db.execute("SELECT * FROM steps WHERE step=?", (step,)).fetchone()
    ensure(row and (row["request"],row["route"],row["epoch"]) == (request,route,cmd["epoch"]))
    if cmd["op"] == "start":
        return {"status":"duplicate","progress":row["status"]}
    return row


def owner(cmd):
    if cmd["route"] == "direct":
        return None
    return digest(dumps([cmd["generation"],cmd["port"],cmd["token"]]).encode())


def direct(db, cmd):
    ensure(not any(importlib.util.find_spec(p) for p in ("keplith", "keplith_worker")))
    ensure(not any(k.upper().startswith("AF_") for k in os.environ))
    # Serialize counters, even when different steps start at once. Never recreate
    # lost evidence and accidentally count the new call as the first one.
    with db:
        db.execute("BEGIN IMMEDIATE")
        with Path("calls").open("r+b") as f:
            ensure(not f.read().strip(b"1"))
            f.write(b"1")
            f.flush()
            os.fsync(f.fileno())
    try:
        report = distort(evaluate(cmd["text"]), cmd["fault"])
        if report["state"] == "succeeded" and len(report["body"].encode("utf-16-le")) > 131072:
            raise ValueError("oversize")
    except (ValueError, RuntimeError):
        report = {"state":"failed"}
    if report["state"] == "unconfirmed" and report["rawReturn"] != "INSUFFICIENT":
        report = {"state":"unconfirmed","rawReturn":None}
    info = {"status":report["state"],"report":report}
    record(db,cmd["step"],status=report["state"],reply_digest=digest(dumps(info).encode()))
    return info


def normalize(row, view):
    # Client.get deliberately permits unknown states and extension fields.
    ensure(isinstance(view, dict))
    status = view["state"]
    fields = {"id","state","agent","version","attempt","worker","publicationId","result","failure"}
    ensure(status in ("waiting","running","cancelled","succeeded","failed","unconfirmed"))
    if status == "unconfirmed":
        fields.add("rawReturn")
    if status == "failed" and "recoveryFailure" in view:
        fields.add("recoveryFailure")
        ensure(view["recoveryFailure"] in ("RETRY_NOT_ALLOWED","DEADLINE_EXCEEDED"))
    ensure(view.keys() == fields)
    ensure((view["agent"],view["version"],view["id"]) == (AGENT,VERSION,row["run"]))
    ensure(type(view["attempt"]) is int)
    if status in ("waiting","cancelled") or (status == "failed" and not view["attempt"]):
        ensure((view["attempt"],view["worker"]) == (0,None))
        ensure(status != "failed" or view.get("recoveryFailure") == "DEADLINE_EXCEEDED")
    else:
        ensure((view["attempt"],view["worker"]) == (1,"A"))
    if status in ("waiting","running"):
        ensure(view["publicationId"] is None)
    else:
        publication = view["publicationId"]
        ensure(isinstance(publication,str) and str(UUID(publication)) == publication)
    ensure((view["failure"] is not None) == (status == "failed"))
    ensure((view["result"] is not None) == (status == "succeeded"))
    info = dict(status=status, run=view["id"], attempt=view["attempt"],
                worker=view["worker"], publication=view["publicationId"])
    if status == "succeeded":
        result = view["result"]
        ensure(isinstance(result,dict) and result.keys() == {"body","sources"})
        ensure(isinstance(result["body"],str) and result["body"].strip())
        ensure(len(result["body"].encode("utf-16-le")) <= 131072)
        ensure(isinstance(result["sources"],list) and 1 <= len(result["sources"]) <= 3)
        ensure(all(isinstance(s,str) and s.strip() for s in result["sources"]))
        info["report"] = dict(state=status, body=result["body"], sources=result["sources"])
    elif status == "unconfirmed":
        # No unexpected raw text crosses back to the local driver.
        ensure(isinstance(view["rawReturn"],str) and view["rawReturn"].strip())
        info["report"] = dict(state=status, rawReturn="INSUFFICIENT" if view["rawReturn"] == "INSUFFICIENT" else None)
    elif status == "failed":
        ensure(isinstance(view["failure"],str) and view["failure"].strip())
        info["report"] = {"state":"failed"}
        info["recovery"] = view.get("recoveryFailure")
        code = view["failure"].split()[0].strip(":")
        info["failure"] = code if code in ("REJECTED","INVALID_RETURN","FUNCTION_ERROR") else "other"
    return info


def receipt(db, step, row, view):
    try:
        info = normalize(row, view)
        publication = digest(dumps(view).encode()) if info["publication"] else None
        reply = digest(dumps(info).encode()) if "report" in info else None
    except (KeyError,TypeError,ValueError,RecursionError):
        return {"status":"pending"}
    # Competing GETs may return out of order. Never regress to waiting or
    # replace a terminal observation, even under the same publication ID.
    result = db.execute("""UPDATE steps SET status=:status, attempt=:attempt, worker=:worker,
                           publication=:publication, publication_digest=:observed, reply_digest=:reply
                           WHERE step=:step AND run=:run AND coalesce(attempt,0)<=:attempt
                           AND (publication IS NULL OR publication_digest=:observed)""",
                        dict(info,step=step,observed=publication,reply=reply))
    return info if result.rowcount else {"status":"pending"}


def platform(db, cmd, row):
    from keplith import Client, ClientError, HTTPError, WaitTimeout
    ensure(not importlib.util.find_spec("keplith_worker"))
    client = Client(cmd["token"], port=cmd["port"], timeout=3)
    step, op = cmd["step"], cmd["op"]
    path = Path(step + ".sdk")
    if row and owner(cmd) != row["owner"]:
        return {"status":"frozen"}
    try:
        if op in ("start","resume"):
            if op == "resume":
                if (cmd.get("confirmed") is not True or not row["sdk"] or row["run"] or row["used"]
                        or row["status"] not in ("unknown","capacity","reserved")
                        or time.monotonic() >= cmd["until"] or not path.is_file()
                        or path.is_symlink() or digest(path.read_bytes()) != row["sdk"]):
                    return {"status":"frozen"}
                gate = db.execute("UPDATE steps SET used=1 WHERE step=? AND used=0 AND run IS NULL",(step,))
                if not gate.rowcount:
                    return {"status":"frozen"}
                run = client.resume(path)
            else:
                try:
                    run = client.start(path,agent=AGENT,version=VERSION,input=cmd["text"])
                finally:
                    if path.is_file():
                        raw = path.read_bytes()
                        saved = strict_loads(raw.decode("ascii"))
                        ensure(saved["request"] == dict(agent=AGENT,version=VERSION,input=cmd["text"]))
                        record(db,step,sdk=digest(raw),submit_key=saved["key"])
                if cmd["fault"] == "crash":
                    os._exit(71)  # durable SDK record, simulated loss before storing the run ID
            record(db,step,run=run,status="submitted")
            return {"status":"submitted","run":run}

        run = row["run"]
        if not run:
            return {"status":"unknown"}
        if op == "diagnose":
            view = client.waiting(run)
            if (view["agent"],view["version"],view["id"]) != (AGENT,VERSION,run):
                return {"status":"pending"}
            return dict(status=view["state"],attempt=view["attempt"],bindings=view["bindings"])
        if op == "cancel":
            current = receipt(db,step,row,client.get(run))
            if current["status"] != "waiting" or time.monotonic() >= cmd["until"]:
                return current
            view = client.cancel(run)
        elif op == "get":
            view = client.get(run)
        else:
            ensure(op == "wait")
            view = client.wait(run,timeout=max(.01,cmd["until"]-time.monotonic()),interval=.08)
        return receipt(db,step,row,view)
    except WaitTimeout:
        return {"status":"timeout"}
    except ClientError as error:
        if op not in ("start","resume"):
            return {"status":"pending"}
        status = "unknown"
        if isinstance(error, HTTPError):
            if error.status == 503 and error.code == "RUN_CAPACITY_FULL":
                status = "capacity"
            elif error.status == 409:
                status = "conflict"
        record(db,step,status=status)
        return {"status":status}


def execute(db,cmd):
    row = claim(db,cmd)
    if isinstance(row,dict):
        return row
    if cmd["route"] == "direct":
        ensure(cmd["op"] == "start")
        return direct(db,cmd)
    return platform(db,cmd,row)


if __name__ == "__main__":
    db = sqlite3.connect("steps.sqlite",isolation_level=None)
    db.row_factory = sqlite3.Row
    try:
        message = strict_loads(sys.stdin.buffer.read(512_000).decode("utf-8"))
        result = execute(db,message)
    except (KeyError,TypeError,ValueError,RecursionError,OSError):
        result = {"status":"invalid"}
    finally:
        db.close()
    result["rule"] = digest(Path("evidence.py").read_bytes())
    sys.stdout.buffer.write(dumps(result).encode("utf-8"))
