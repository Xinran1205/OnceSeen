"""A local, write-only maintenance window. Nothing is queried when opening it."""

from datetime import datetime, timedelta
from pathlib import Path
from queue import SimpleQueue
from threading import Thread
import tkinter as tk
from tkinter import messagebox, ttk

from . import HOSTS, transport


def _midnight(text, *, following=False):
    day = datetime.strptime(text, "%Y-%m-%d")
    if text != day.date().isoformat():
        raise ValueError("invalid date format")
    if following:
        # Add one local calendar day before resolving the UTC instant. Days
        # containing a daylight-saving transition need not span 24 hours.
        day += timedelta(days=1)
    stamp = int(day.timestamp()) * 1000
    if not 0 <= stamp <= 10**14 or datetime.fromtimestamp(stamp / 1000) != day:
        raise ValueError("invalid local date")
    return stamp


def _action(mode, host, first, stop):
    if mode == "host":
        host = host.strip().lower()
        if host not in HOSTS:
            raise ValueError("unsupported hostname")
        return {"op": "forget", "host": host}, f"清除主机 {host} 的本机记录"
    if mode == "dates":
        start, end = _midnight(first), _midnight(stop, following=True)
        if start >= end:
            raise ValueError("invalid time range")
        return ({"op": "forget", "start": start, "end": end},
                f"按本机时间清除 {first} 至 {stop}（含首尾两天）所有站点的记录")
    if mode == "all":
        return {"op": "forget", "all": True}, "清除所有本机记录，保留配对和记录设置"
    if mode == "unpair":
        return {"op": "unpair"}, "解除本机配对、撤销所有站点许可并清空全部本机记录"
    raise ValueError("choose a scope")


def _send(home, service_cmd, action):
    try:
        reply = transport.request(home, service_cmd, {**action, "confirmed": True})
        return reply.get("ok") is True
    except Exception:
        return False


def maintain(home: Path, service_cmd: list[str]) -> int:
    root = tk.Tk()
    root.title("曾见 · 合成试验维护")
    root.resizable(False, False)
    frame = ttk.Frame(root, padding=22)
    frame.pack()

    def label(text, row, **style):
        ttk.Label(frame, text=text, **style).grid(row=row, column=0, sticky="w", pady=3)

    label("清除本机记录", 0, font=("Microsoft YaHei UI", 15, "bold"))
    label("仅处理当前用户的曾见试验副本。这里不显示浏览内容或记录数量。", 1)
    mode = tk.StringVar(value="host")
    host, first, stop = tk.StringVar(), tk.StringVar(), tk.StringVar()
    status = tk.StringVar(value="清除记录不会清理浏览器历史。确认前可随时关闭。")
    result = SimpleQueue()
    failed = False

    def radio(text, key, row):
        ttk.Radiobutton(frame, text=text, variable=mode, value=key).grid(
            row=row, column=0, sticky="w", pady=(12, 4))

    radio("按站点清除", "host", 2)
    host_field = ttk.Entry(frame, textvariable=host, width=38)
    host_field.grid(row=3, column=0, sticky="w", padx=20)
    label("     手动输入准确主机名，不含协议、路径或通配符。", 4)
    radio("按日期清除所有站点的记录", "dates", 5)
    dates = ttk.Frame(frame)
    dates.grid(row=6, column=0, sticky="w", padx=20)
    date_fields = []
    for text, value in (("从", first), ("到", stop)):
        ttk.Label(dates, text=text).pack(side="left")
        field = ttk.Entry(dates, textvariable=value, width=14)
        field.pack(side="left", padx=6)
        date_fields.append(field)
    label("     使用 YYYY-MM-DD 格式。按本机时区计算，含起始日和截止日。", 7)
    radio("清空全部记录，保留配对和记录设置", "all", 8)
    radio("解除配对并清空全部记录", "unpair", 9)
    ttk.Separator(frame).grid(row=10, column=0, sticky="ew", pady=14)
    ttk.Label(frame, textvariable=status, wraplength=430).grid(row=11, column=0, sticky="w")
    actions = ttk.Frame(frame)
    actions.grid(row=12, column=0, sticky="e", pady=(15, 0))

    def refresh(*_):
        host_field.configure(state="normal" if mode.get() == "host" else "disabled")
        for field in date_fields:
            field.configure(state="normal" if mode.get() == "dates" else "disabled")

    def finish():
        nonlocal failed
        if result.empty():
            root.after(80, finish)
            return
        failed = not result.get()
        if failed:
            messagebox.showerror("未确认完成", "无法确认清理结果。请检查本机服务，核实后再操作。", parent=root)
        else:
            messagebox.showinfo("已处理", "本机服务已完成所选范围的清理。", parent=root)
        root.destroy()

    def submit():
        try:
            action, description = _action(mode.get(), host.get(), first.get(), stop.get())
        except (ValueError, OSError, OverflowError):
            status.set("请核对主机名，或输入有效日期并确保截止日不早于起始日。")
            return
        if not messagebox.askokcancel("确认清除", description + "？\n\n此操作不可撤销。",
                                     default="cancel", icon="warning", parent=root):
            status.set("已取消，未提交清理请求。")
            return
        root.protocol("WM_DELETE_WINDOW", lambda: None)
        for widget in (*frame.winfo_children(), *actions.winfo_children(), *date_fields):
            widget.state(["disabled"])
        status.set("正在联系本机服务，请稍候…")
        Thread(target=lambda: result.put(_send(home, service_cmd, action)), daemon=True).start()
        root.after(80, finish)

    mode.trace_add("write", refresh)
    refresh()
    ttk.Button(actions, text="关闭", command=root.destroy).pack(side="left", padx=6)
    ttk.Button(actions, text="核对范围…", command=submit).pack(side="left")
    root.mainloop()
    return int(failed)
