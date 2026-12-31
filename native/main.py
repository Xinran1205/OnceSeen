"""Entry points for the Windows test-site pilot. No listener on the network."""

import ctypes
from datetime import timedelta, timezone
import os
from pathlib import Path
import sqlite3
import sys

from onceseen import ORIGIN, install, transport
from onceseen.service import Service


def confirm(code):
    message = f"请核对曾见扩展中的配对码\n\n{code}\n\n只有两处显示相同且是你刚刚发起配对时，才选择“是”。"
    return ctypes.windll.user32.MessageBoxW(None, message, "OnceSeen · 核对配对码",
                                           0x4 | 0x20 | 0x100 | 0x40000) == 6


def run():
    frozen = getattr(sys, "frozen", False)
    exe = Path(sys.executable)
    lab = frozen and (Path(sys._MEIPASS) / "lab.flag").is_file()
    args = sys.argv[1:]
    if frozen and not args:
        return install.install_ui()
    if frozen and args == ["--uninstall"]:
        return install.uninstall_ui()

    service_cmd = [str(exe)] if frozen else [str(exe), str(Path(__file__).resolve())]
    service_cmd.append("--serve")
    options = {}
    if lab:
        home = exe.parent / "test-data"
        if not (home / ".lab").is_file():
            return 2
        options["tz"] = timezone(timedelta(hours=8))
        options["clock"] = lambda: int((home / "clock.txt").read_text(encoding="ascii"))
    else:
        home = Path(os.environ["LOCALAPPDATA"]) / "OnceSeen-RecallLab" / "data"

    if args == ["--serve"]:
        app = None

        def dispatch(conn, msg):
            nonlocal app
            if app is None:
                if msg["op"] == "_disconnect":
                    return {}
                try:
                    app = Service(home, (lambda code: True) if lab else confirm, **options)
                except (OSError, sqlite3.Error, ValueError):
                    # Do not treat a missing or incompatible collection as an unpaired profile.
                    return {"ok": False, "error": "storage"}
            return app.handle(conn, msg)

        try:
            transport.serve(home, dispatch)
        finally:
            if app:
                app.close()
    elif args == ["--maintain"]:
        from onceseen.maintenance import maintain
        return maintain(home, service_cmd)
    elif args and args[0] == ORIGIN:
        transport.bridge(home, service_cmd, args[0], ORIGIN)
    else:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(run())
