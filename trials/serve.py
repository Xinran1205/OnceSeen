"""Installed Worker A entry. Only a trial operator controls this isolated cwd."""

import os
from pathlib import Path
import time

from evidence import AGENT, VERSION, distort, evaluate


HOME = Path.cwd()


def _setting(name, default=""):
    try:
        return (HOME / name).read_text(encoding="ascii").strip()
    except FileNotFoundError:
        return default


def invoke(text):
    if any(key.upper().startswith("AF_") for key in os.environ):
        raise RuntimeError("unexpected platform environment")
    # One serial Worker owns the pre-created counter. Never recreate a lost
    # counter and accidentally turn an unknown call history into a fresh one.
    with (HOME / "calls").open("r+b") as stream:
        stream.seek(0, os.SEEK_END)
        stream.write(b"1")
        stream.flush()
        os.fsync(stream.fileno())
    fault = _setting("fault")
    if fault == "barrier":
        deadline = time.monotonic() + 6
        while not (HOME / "release").exists():
            if time.monotonic() >= deadline:
                raise TimeoutError("trial barrier")
            time.sleep(0.02)
        fault = ""
    return distort(evaluate(text), fault)


def to_report(outcome):
    from keplith_worker import REJECTED, Report

    if outcome["state"] == "succeeded":
        return Report(outcome["body"], outcome["sources"])
    if outcome["state"] == "unconfirmed":
        return outcome["rawReturn"]
    if outcome == {"state": "failed", "error": "REJECTED"}:
        return REJECTED
    raise ValueError("unsupported outcome")


if __name__ == "__main__":
    from keplith_worker import serve

    serve(AGENT, _setting("version", VERSION), invoke, to_report, timeout_seconds=9)
