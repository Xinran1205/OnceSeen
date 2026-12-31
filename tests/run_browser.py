"""Run synthetic Chrome scenarios with a separately built, non-installable native host."""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "native"))

from onceseen import ORIGIN, transport
from onceseen.install import temporary_registration


def run_case(bundle, name, demo, check_demo):
    home = bundle / "test-data"
    # A unique sandbox per replay. Never erase data from an earlier run.
    home.mkdir()
    (home / ".lab").touch()
    with tempfile.TemporaryDirectory(dir=bundle, prefix="ended-") as done:
        try:
            # This workstation can report "locked" throughout headless runs. Simulate only the
            # OS signal in the throwaway lab extension. Never change the packaged worker.
            extension = Path(done) / "extension"
            shutil.copytree(bundle / "extension", extension)
            # Unattended Chrome cannot click its own optional-host permission prompt.
            # Still require each per-site product grant and its corresponding native epoch.
            path = extension / "manifest.json"
            manifest = json.loads(path.read_text(encoding="utf-8"))
            manifest["host_permissions"] = manifest.pop("optional_host_permissions")
            path.write_text(json.dumps(manifest), encoding="utf-8")
            worker = extension / "background.js"
            shim = (ROOT / "tests" / "worker-probe.js").read_text(encoding="utf-8")
            worker.write_text(shim + worker.read_text(encoding="utf-8"), encoding="utf-8")
            args = ["node", "tests/browser.mjs", str(extension), str(home), name]
            if demo:
                args.append("--demo")
            if check_demo:
                args.append("--check-demo")
            subprocess.run(args, cwd=ROOT, check=True, timeout=720 if demo else 120)
        finally:
            for _ in range(140):
                time.sleep(0.1)
                with transport.writer_guard(home) as free:
                    if free:
                        break
            else:
                raise RuntimeError("test service still active")
            home.rename(Path(done) / "data")
        # The service has exited. Scan the isolated store, including any journal, before cleanup.
        markers = ["蓝杉九四七", "量子传感器"]
        if name == "Q00":
            markers.extend(["图二把长期记忆分为三类。", "给助手一段更长的过去"])
        for file in (Path(done) / "data").rglob("*"):
            if file.is_file():
                raw = file.read_bytes()
                if any(marker.encode("utf-8") in raw for marker in markers):
                    raise AssertionError("unexpected synthetic marker in local store")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("cases", nargs="*", default=["Q00", "Q01", "Q02", "Q17", "Q17b"])
    p.add_argument("--demo", action="store_true", help="Open Q01 for interaction in a temporary offline profile")
    p.add_argument("--check-demo", action="store_true", help="Verify the demo up to its handoff, then close")
    args = p.parse_args()
    if args.demo or args.check_demo:
        args.cases = ["Q01"]
    bundle = ROOT / ".local" / "lab" / "OnceSeen"
    if not (bundle / "_internal" / "lab.flag").is_file():
        raise SystemExit("Run tools/build.ps1 -TestBuild first.")
    with temporary_registration(bundle / "OnceSeen.exe", ORIGIN):
        for name in args.cases:
            print("Running", name, flush=True)
            run_case(bundle, name, args.demo, args.check_demo)


if __name__ == "__main__":
    main()
