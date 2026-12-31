"""Windows-only synthetic delivery trial. No endpoint, input or token arguments."""
import argparse
from collections import Counter
from contextlib import closing, contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
from uuid import UUID
from zipfile import ZipFile

from build import PACKAGES, REVISION, ROOT
from compare import compare, direct
from oracle import open_batch, read_cases, require
from session import Application, Step


def verify_build(folder):
    require(folder.is_absolute() and folder.resolve() == folder)
    require(not any((path / ".git").exists() for path in (folder,*folder.parents)))
    manifest = json.loads((folder / "build.json").read_bytes())
    require(manifest["revision"] == REVISION)
    names = ["control.jar"]
    for role, module, version, _ in PACKAGES:
        target = folder / role / "Lib/site-packages"
        names.append(f"dist/keplith_{role}-{version}-py3-none-any.whl")
        with ZipFile(folder / names[-1]) as wheel:
            expected = {name for name in wheel.namelist() if name.startswith(module+"/") and name.endswith(".py")}
            actual = {p.relative_to(target).as_posix() for p in (target/module).rglob("*.py")}
            require(expected == actual and module+"/__init__.py" in expected)
            require(all(wheel.read(name) == (target/name).read_bytes() for name in expected))
    require(manifest["sha256"] == {name:hashlib.sha256((folder/name).read_bytes()).hexdigest() for name in names})


def chrome(*args):
    env = {k:v for k,v in os.environ.items() if not k.upper().startswith(("AF_", "ONCESEEN_", "PYTHON"))}
    start = time.monotonic()
    proc = subprocess.run([sys.executable,"-B","tests/run_browser.py",*args], env=env, cwd=ROOT,
                          stdin=subprocess.DEVNULL, capture_output=True)
    if proc.returncode:
        labels = re.findall(rb"(?m)^Running ([QW][0-9]{2}b?)\r?$",proc.stdout)
        case = labels[-1].decode("ascii") if labels else "registration"
        errors = re.findall(rb"(?m)^(\w{1,24}Error|TimeoutExpired):",proc.stderr)
        kind = errors[-1].decode("ascii") if errors else "driver"
        raise RuntimeError(f"browser replay failed ({case}, {kind}); check tests/run_browser.py separately")
    print("chrome",args[0],"ms",round(1000*(time.monotonic()-start)), flush=True)


def size(folder):
    return sum(p.stat().st_size for p in folder.rglob("*") if p.is_file())


def pending(root, runs):
    # Only random local step IDs and observed Run IDs survive failed reconciliation.
    # Missing/corrupt journals are explicit. Never export SDK inputs or submission keys.
    steps = []
    incomplete = False
    for path in root.glob("*/steps.sqlite"):
        try:
            with closing(sqlite3.connect(path.as_uri()+"?mode=ro",uri=True,timeout=1)) as db:
                for step, run in db.execute("SELECT step,run FROM steps WHERE publication IS NULL"):
                    if not re.fullmatch("[a-f0-9]{32}",step):
                        raise ValueError
                    steps.append(dict(step=step, run=str(UUID(run)) if run else None))
        except (sqlite3.Error,TypeError,ValueError,AttributeError):
            incomplete = True
    active = []
    for run, row in runs.items():
        if row.get("state") not in ("cancelled","failed","succeeded","unconfirmed"):
            try:
                active.append(str(UUID(run)))
            except (TypeError,ValueError,AttributeError):
                incomplete = True
    location = Path(tempfile.mkdtemp(prefix="OnceSeenPending-",dir=root.parent))
    (location/"pending.json").write_text(json.dumps(dict(status="unknown",steps=steps,
        unsettled=active,incomplete=incomplete)),encoding="ascii")
    return location


@contextmanager
def settle(root, control, proxy):
    try:
        yield
    finally:
        seen = {}
        try:
            inventory(control,proxy,seen)
        except BaseException as error:
            location = pending(root,seen)
            raise RuntimeError("reconciliation incomplete, IDs only in TEMP/" + location.name) from error


def inventory(control, proxy, seen=None):
    from admission import _runs
    import win32api
    import win32process

    end = time.monotonic() + control.deadline + 6
    while True:
        runs = _runs(control)
        if seen is not None:
            seen.update(runs)
        active = [r for r in runs.values() if r["state"] in ("waiting","running")]
        if not active:
            break
        if time.monotonic() >= end:
            raise TimeoutError("unsettled trial")
        time.sleep(.2)
    require(all(row["state"] in ("cancelled","succeeded","failed","unconfirmed")
                and row["publicationId"] for row in runs.values()))
    if seen is not None:
        require(runs.keys() == seen.keys())
    handle = win32api.OpenProcess(0x410, False, control.process.pid)
    try:
        peak = win32process.GetProcessMemoryInfo(handle)["PeakWorkingSetSize"]
    finally:
        handle.Close()
    print("settled",len(runs),dict(Counter(r["state"] for r in runs.values())),
          "attempts",sum(r["attempt"] for r in runs.values()),
          "submit",proxy.count("submit"),"forwarded",proxy.forwarded("submit"),
          "java_peak_ws",peak,"control_bytes",size(control.folder),flush=True)
    return runs


def refusals(app, case):
    before = app.proxy.count("submit")
    for mutate in (lambda s:"{}", lambda s:s.replace('"evidence":','"evidence":[],"evidence":'),
                   lambda s:s.replace("长期记忆","https://alpha.test"), lambda s:s.replace("长期记忆","m"*301)):
        step = Step(app,open_batch(case))
        step.batch.text = mutate(step.batch.text)
        try:
            step.call("start")
        except ValueError:
            pass
        else:
            raise AssertionError("modified batch admitted")
    step = Step(app,open_batch(case))
    step.invalidate("revoke")
    require(step.call("start")["status"] == "expired")
    require(app.proxy.count("submit") == before and app.calls == 0 and not app.entries())


def platform(root, build, baseline, cases, faults):
    from admission import admission, rollback
    from control import Control
    from proxy import TrialProxy
    from recovery import registrations, disconnect, cancellation

    start = time.monotonic()
    # Control owns its sibling directory. A refused shutdown must also veto deletion.
    with Control(root.parent,build/"control.jar",capacity=1) as control, TrialProxy(control.port) as proxy:
        print("ready_ms",round(1000*(time.monotonic()-start)),"build_bytes",size(build),flush=True)
        with settle(root,control,proxy):
            app = Application(root,build,control,proxy)
            refusals(app,cases[1])
            compare(root,cases,build,control,proxy,baseline)
            require(len(inventory(control,proxy)) == 15 and proxy.count("submit") == 15)
            if faults:
                for exercise in (registrations,admission,disconnect,cancellation,rollback):
                    exercise(root,build,app,cases[1])
                require(proxy.count("submit") == 37 and proxy.forwarded("submit") == 34)
        require(not list(root.glob("worker-*")))
        print("sdk_files_before_cleanup",len(list(root.glob("*/*.sdk"))),flush=True)
    require(not control.folder.exists() and control.process.poll() is not None and proxy.fileno() == -1)


def run(build, faults):
    with tempfile.TemporaryDirectory(prefix="OnceSeenVerify-") as temp:
        root = Path(temp).resolve()
        require(not any((p/".git").exists() for p in (root,*root.parents)))
        chrome("--evidence",root/"first")
        baseline = direct(root/"first")
        chrome("Q01")
        if build:
            verify_build(build)
            chrome("--evidence",root/"second")
            cases = read_cases(root/"second")
            platform(root,build,baseline,cases,faults)
    require(not root.exists())
    if build:
        # Fresh local query after the SDK records, authority, server and DB are gone.
        with tempfile.TemporaryDirectory(prefix="OnceSeenReturn-") as temp:
            app = Application(Path(temp))
            step = Step(app,open_batch(baseline["observations"][1]))
            require(step.decide(step.call("start")) == "possible_match" and app.calls == 1)
        require(not Path(temp).exists())
        chrome("Q01")
    print("verified", "platform and direct" if build else "direct only", "cleaned", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build",type=Path,help="trusted external directory from trials/build.py")
    parser.add_argument("--faults",action="store_true",help="include interruption and restore drills")
    parser.add_argument("--allow-one-resend",action="store_true",
                        help="allow at most one same-key POST per eligible synthetic loss drill, possibly first execution")
    options = parser.parse_args()
    if options.faults != options.allow_one_resend or options.faults and not options.build:
        parser.error("--faults and --allow-one-resend must be used together with --build")
    run(options.build,options.faults)
