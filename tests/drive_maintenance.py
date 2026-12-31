"""Use real Tk fields with hidden windows and deterministic confirmation responses."""

from unittest.mock import patch

from onceseen import maintenance


def drive_maintenance(mode, confirm, home, command, day="2026-12-29"):
    root = maintenance.tk.Tk()
    root.withdraw()
    errors = []

    def exercise():
        try:
            frame, = root.winfo_children()
            children = frame.winfo_children()
            options = {w.cget("value"): w for w in children
                       if isinstance(w, maintenance.ttk.Radiobutton)}
            options[mode].invoke()
            if mode == "dates":
                for panel in (w for w in children if isinstance(w, maintenance.ttk.Frame)):
                    for field in panel.winfo_children():
                        if isinstance(field, maintenance.ttk.Entry):
                            field.insert(0, day)
            children[-1].winfo_children()[-1].invoke()
        except Exception as exc:
            errors.append(exc)
        if not confirm or errors:
            root.destroy()

    root.after(0, exercise)
    root.after(20000, root.destroy)
    with (patch.object(maintenance.tk, "Tk", return_value=root),
          patch.object(maintenance.messagebox, "askokcancel", return_value=confirm) as prompt,
          patch.object(maintenance.messagebox, "showinfo") as notice,
          patch.object(maintenance.messagebox, "showerror") as error):
        maintenance.maintain(home, command)
        if errors:
            raise errors[0]
        prompt.assert_called_once()
        if prompt.call_args.kwargs["default"] != "cancel":
            raise AssertionError("maintenance must default to cancel")
        error.assert_not_called()
        if notice.call_count != int(confirm):
            raise AssertionError("unexpected maintenance completion")
