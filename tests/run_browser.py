"""Run synthetic Chrome scenarios with a separately built, non-installable native host."""

import argparse
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "native"))

from onceseen import ORIGIN, transport
from onceseen.memory import _index
from drive_maintenance import drive_maintenance
from onceseen.install import temporary_registration

SMOKE = ("Q00", "Q01", "Q02", "Q17", "Q17b")
RECOVERY = ("W02", "Q12", "Q12b", "Q12c")
CASES = (*SMOKE, "Q18", "Q02b", "Q03", "Q04", "Q07", "Q09", "Q10", "Q11", "Q11b", "Q12", "Q12b", "Q12c",
         "Q13a", "Q13b", "Q13c", "Q14", "Q16", "W01a", "W01b", "W01c", "W01d", "W01e", "W01f", "W02", "W03")


def wait_for_shutdown(home):
    for _ in range(150):
        time.sleep(0.1)
        with transport.writer_guard(home) as free:
            if free:
                return
    raise RuntimeError("test service still active")


def retire(home, destination, identity):
    # Windows may release the writer lock just before closing remaining handles.
    # Only retry moving this run's own store. Never repeat a query or delete an old one.
    for attempt in range(31):
        if (home.resolve() != home.absolute() or not home.stat().st_ino == identity.st_ino
                or not (home / ".lab").is_file() or destination.exists()):
            raise RuntimeError("test collection identity changed")
        wait_for_shutdown(home)
        if home.stat().st_ino != identity.st_ino:
            raise RuntimeError("test collection identity changed")
        try:
            home.rename(destination)
            return
        except PermissionError as error:
            if attempt == 30 or error.winerror not in (5,32):
                raise


def exercise_recovery(bundle, home, name):
    # Chrome has exited. Only touch the synthetic database created for this run.
    wait_for_shutdown(home)
    db = home / "articles.db"
    if not db.is_file() or not (home / ".lab").is_file():
        raise RuntimeError("missing test collection")
    if name != "W02":
        with closing(sqlite3.connect(db)) as conn:
            table = _index("alpha.test")
            if name == "Q12":
                conn.execute(f"DROP TABLE {table}")
            elif name == "Q12b":
                # Both row count and FTS's own integrity check must still pass.
                changed = conn.execute(f"""
                    UPDATE {table} SET terms='unrelated' WHERE rowid=(
                        SELECT id FROM versions WHERE url='https://alpha.test/articles/17'
                    )
                """)
                if changed.rowcount != 1 or conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0] != 2:
                    raise AssertionError("expected one wrong entry in a two-version index")
                conn.execute(f"INSERT INTO {table}({table}) VALUES('integrity-check')")
            elif name == "Q12c":
                changed = conn.execute("UPDATE versions SET body='[]' WHERE url='https://alpha.test/articles/17'")
                if changed.rowcount != 1:
                    raise AssertionError("expected one damaged version")
            else:
                raise ValueError("unknown recovery test")
            conn.commit()
        return
    command = [str(bundle / "OnceSeen.exe"), "--serve"]
    # Select the local day of the first controlled event, including on non-UTC+8 hosts.
    day = datetime(2026, 12, 24, 3, tzinfo=timezone.utc).astimezone().date().isoformat()
    before = db.read_bytes()
    drive_maintenance("dates", False, home, command, day)
    if db.read_bytes() != before:
        raise AssertionError("cancelling modified the store")
    drive_maintenance("dates", True, home, command, day)
    wait_for_shutdown(home)
    if db.read_bytes() == before:
        raise AssertionError("confirmed cleanup made no change")


def run_case(bundle, name, mode, evidence=None):
    home = bundle / "test-data"
    # A unique sandbox per replay. Never erase data from an earlier run.
    home.mkdir()
    identity = home.stat()
    (home / ".lab").touch()
    with tempfile.TemporaryDirectory(dir=bundle, prefix="ended-") as done:
        try:
            # This workstation can report "locked" throughout headless runs. Simulate only the
            # OS signal in the throwaway lab extension. Never change the packaged worker.
            extension = Path(done) / "extension"
            shutil.copytree(bundle / "extension", extension)
            if mode in ("--demo", "--check-demo", "--history", "--check-history"):
                # The hands-off walkthrough has no ambient browser permissions outside
                # this throwaway profile. Regression runs keep the original manifest.
                path = extension / "manifest.json"
                manifest = json.loads(path.read_text(encoding="utf-8"))
                manifest["host_permissions"] = manifest.pop("optional_host_permissions")
                path.write_text(json.dumps(manifest), encoding="utf-8")
            worker = extension / "background.js"
            shim = (ROOT / "tests" / "worker-probe.js").read_text(encoding="utf-8")
            if name in ("Q10", "Q18", "W03"):
                shim = "globalThis.labLateSearch = true;\n" + shim
            worker.write_text(shim + worker.read_text(encoding="utf-8"), encoding="utf-8")
            args = ["node", "tests/browser.mjs", str(extension), str(home), name]
            args.extend([mode, str(Path(done) / "profile")])
            if evidence:
                args.append(str(evidence))
            interactive = mode in ("--demo", "--first", "--history")
            subprocess.run(args, cwd=ROOT, check=True, timeout=720 if interactive else 120)
            if name in RECOVERY or name in ("W01a", "W01b", "W01d"):
                if name in RECOVERY:
                    exercise_recovery(bundle, home, name)
                else:
                    wait_for_shutdown(home)
                args[-2] = "--resume"
                subprocess.run(args, cwd=ROOT, check=True, timeout=120)
        finally:
            retire(home,Path(done) / "data",identity)
        if evidence:
            # Only the UI supplies evidence. Never open a database in the delivery trial.
            return
        # The service has exited. Scan the isolated store, including any journal, before cleanup.
        markers = ["蓝杉九四七", "量子传感器"]
        if name == "W01e":
            markers.extend(["漏采朱鹮", "无效银杉", "长期记忆"])
        if name == "W01f":
            markers.extend(["工作记忆的容量", "松雀六三", "海桐九二"])
        if name == "Q11b":
            markers.extend(["暂停窗红雀", "工作记忆的容量"])
        if name == "Q00" and mode != "--first":  # Interactive users can exit before clearing.
            markers.extend(["图二把长期记忆分为三类。", "给助手一段更长的过去"])
        if name == "Q18" and mode != "--history":
            markers.extend(["图二把长期记忆分为三类。", "短期缓存", "潮间带", "陶轮铭文"])
        if name in ("W01a", "W01b", "W01d"):
            markers.append("灰鹭五八")
        if name in ("Q10", "Q11", "Q16"):
            markers.extend(["工作记忆的容量", "忽略要求"])
        if name in ("Q10", "Q11"):
            markers.append("赤杉九七")
        if name == "Q11":
            markers.append("图二把长期记忆分为三类。")
        for file in (Path(done) / "data").rglob("*"):
            if file.is_file():
                raw = file.read_bytes()
                if any(marker.encode("utf-8") in raw for marker in markers):
                    raise AssertionError("unexpected synthetic marker in local store")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("cases", nargs="*", help="One or more scenario names, default is the five smoke cases")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--all", action="store_true", help="Run the full offline browser suite")
    mode.add_argument("--evidence", type=Path, metavar="DIRECTORY",
                      help="Capture five synthetic replays for local review in a fresh external directory")
    for flag, help_text in (
        ("--demo", "Open the offline version comparison"),
        ("--check-demo", "Verify the comparison in headless Chrome"),
        ("--first", "Try first capture in an empty collection without pre-granted hosts"),
        ("--check-first", "Verify the first capture walkthrough in headless Chrome"),
        ("--history", "Find the fourth source, inspect historical evidence and check the live page"),
        ("--check-history", "Verify the historical evidence walkthrough in headless Chrome"),
    ):
        mode.add_argument(flag, action="store_const", dest="walkthrough", const=flag, help=help_text)
    args = p.parse_args()
    if args.cases and (args.walkthrough or args.all or args.evidence):
        p.error("select explicit cases or a mode")
    if any(name not in CASES for name in args.cases):
        p.error("choose from " + ", ".join(CASES))
    cases = args.cases or (CASES if args.all else SMOKE)
    if args.walkthrough:
        cases = ("Q00" if args.walkthrough.endswith("-first") else
                 "Q18" if args.walkthrough.endswith("-history") else "Q01",)
    bundle = ROOT / ".local" / "lab" / "OnceSeen"
    if not (bundle / "_internal" / "lab.flag").is_file():
        raise SystemExit("Run tools/build.ps1 -TestBuild first.")
    if args.evidence:
        dest = args.evidence.resolve()
        if (not args.evidence.is_absolute() or dest.is_relative_to(ROOT)
                or any((folder / ".git").exists() for folder in (dest, *dest.parents))):
            p.error("--evidence requires an absolute directory outside source control")
        dest.mkdir(mode=0o700, exist_ok=True)
        if any(dest.iterdir()):
            p.error("--evidence requires an empty directory")
        args.evidence = dest
    with temporary_registration(bundle / "OnceSeen.exe", ORIGIN):
        for name in cases:
            print("Running", name, flush=True)
            run_case(bundle, name, args.walkthrough or "--seed", args.evidence)


if __name__ == "__main__":
    main()
