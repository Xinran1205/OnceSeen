"""Single-writer application boundary. No network, remote models or browser history."""

import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

from . import HOSTS
from .memory import Memory, _RETENTION_MS

_ARTICLE = re.compile(r"https://(alpha\.test|beta\.test)/articles/[0-9]{1,16}")
_ID = re.compile(r"[a-f0-9]{32,64}")
_TTL = 120


def require(ok):
    if not ok:
        raise ValueError("denied")


def text(value, limit):
    require(isinstance(value, str) and value.strip() and "\x00" not in value and len(value) <= limit)
    value.encode("utf-8")
    return value


def check_page(msg):
    url = msg["url"]
    match = _ARTICLE.fullmatch(url)
    require(match)
    paragraphs = msg["paragraphs"]
    require(isinstance(paragraphs, list) and 1 <= len(paragraphs) <= 100)
    require(sum(len(text(p, 2000)) for p in paragraphs) <= 40_000)
    return match[1], dict(url=url, title=text(msg["title"], 200), paragraphs=paragraphs)


def wipe_filter(msg):
    host, start, end = (msg.get(k) for k in ("host", "start", "end"))
    require(host is None or host in HOSTS)
    if start is not None or end is not None:
        require(host is None and type(start) is int and type(end) is int and 0 <= start < end <= 10**14)
    else:
        require(host or msg.get("all") is True)
    return dict(host=host, start=start, end=end)


@dataclass
class Session:
    identity: str
    seq: int = 0
    scopes: dict = field(default_factory=dict)
    cards: dict = field(default_factory=dict)
    openings: dict = field(default_factory=dict)

    def discard_expired(self, now):
        # A handed-off navigation has its own deadline, even after the popup closes.
        for entries in (self.cards, self.openings):
            for key, (deadline, _) in list(entries.items()):
                if deadline <= now:
                    del entries[key]


class Service:
    """All calls serialized by transport. Only a system dialog can approve first pairing."""

    def __init__(self, home: Path, confirm, *, clock=None, tz=None):
        self.confirm = confirm
        self.clock = clock or (lambda: time.time_ns() // 1_000_000)
        self.sessions = {}
        self.pending = None
        self.db = sqlite3.connect(home / "access.db", check_same_thread=False)
        self.db.execute("PRAGMA secure_delete=ON")
        self.db.execute("CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, data TEXT NOT NULL)")
        existing = self.db.execute("SELECT data FROM settings WHERE id=1").fetchone()
        self.state = json.loads(existing[0]) if existing else dict(
            pair=None, paused=False, grants={}, revision=0, wipe=None)
        # Missing access metadata must never attach an existing collection to a new profile.
        if not existing:
            require(not (home / "articles.db").exists())
            self._save()
        self.memory = Memory(home / "articles.db", tz=tz)

    def close(self):
        self.memory.close()
        self.db.close()

    def _save(self):
        try:
            with self.db:
                self.db.execute("REPLACE INTO settings VALUES(1,?)", (json.dumps(self.state),))
        except sqlite3.Error:
            self.sessions.clear()
            self.state = json.loads(self.db.execute("SELECT data FROM settings WHERE id=1").fetchone()[0])
            raise

    def _invalidate(self, wipe):
        self.state["revision"] += 1
        self.state["wipe"] = wipe
        for session in self.sessions.values():
            session.cards.clear()
            session.openings.clear()
        self._save()  # persist lock before changing article/FTS rows

    def _change(self, wipe=None):
        self._invalidate(wipe)
        self._finish_wipe()

    def _finish_wipe(self):
        if self.state["wipe"] is not None:
            self.memory.forget(**self.state["wipe"])
            self.state["wipe"] = None
            self._save()

    def _pair(self, connection, session, op):
        require(not self.state["pair"])
        if op == "begin":
            require(not self.pending or self.pending[1] <= time.monotonic())
            code = f"{secrets.randbelow(1_000_000):06d}"
            answers = []
            self.pending = (connection, time.monotonic() + 90, code, answers)
            threading.Thread(target=lambda: answers.append(self.confirm(code)), daemon=True).start()
            return {"pairCode": code}
        require(self.pending and self.pending[0] == connection)
        _, deadline, code, answers = self.pending
        if time.monotonic() < deadline and not answers:
            return {"pairCode": code}
        self.pending = None
        require(time.monotonic() < deadline and answers == [True])
        self.state["pair"] = session.identity
        self._save()
        return {"paired": True}

    def handle(self, connection: str, message: dict) -> dict:
        # Do not expose exceptions, queries or stored material in error frames.
        try:
            tick = time.monotonic()
            for session in self.sessions.values():
                session.discard_expired(tick)
            return {"ok": True, **self._handle(connection, message)}
        except (ValueError, TypeError, KeyError, AttributeError, OverflowError):
            return {"ok": False, "error": "denied"}
        except (sqlite3.Error, OSError):
            return {"ok": False, "error": "storage"}

    def _handle(self, connection, m):
        op = m["op"]
        if op == "_disconnect":
            self.sessions.pop(connection, None)
            if self.pending and self.pending[0] == connection:
                self.pending = None
            return {}
        self._finish_wipe()
        if connection.startswith("admin:"):
            require(op in ("forget", "unpair") and m.get("confirmed") is True)
            if op == "unpair":
                self.state.update(grants={}, pair=None, paused=False)
                self.sessions.clear()
                self.pending = None
                self._change({"host": None})
            else:
                self._change(wipe_filter(m))
            return {}
        require(connection.startswith("browser:") and type(m["v"]) is int and m["v"] == 1
                and type(m["seq"]) is int)
        if op == "hello":
            require(connection not in self.sessions and m["seq"] == 0 and _ID.fullmatch(m["token"]))
            identity = hashlib.sha256(m["token"].encode("ascii")).hexdigest()
            self.sessions[connection] = Session(identity)
            return dict(paired=self.state["pair"] == identity)
        session = self.sessions[connection]
        require(m["seq"] == session.seq + 1)
        session.seq += 1
        if op in ("begin", "confirm"):
            return self._pair(connection, session, op)
        require(self.state["pair"] and hmac.compare_digest(session.identity, self.state["pair"]))
        require(op in ("status", "bind", "release", "observe", "verify", "grant", "search",
                       "open", "pause", "rebuild", "forget") and isinstance(m["proof"], dict))
        grants = self.state["grants"]
        for host, epoch in m.get("removed", {}).items():
            if host in grants and grants[host]["epoch"] == epoch:
                del grants[host]
                self._change({"host": host})
        proof = m["proof"]
        active = {h: g for h, g in grants.items() if proof.get(h) == g["epoch"]}
        now = self.clock()
        try:
            expired = self.memory.expire(now)
        except (sqlite3.Error, OSError):
            # Save the original exclusive cutoff. The clock may have moved
            # backwards by the time the next request can finish this deletion.
            self._invalidate({"end": now - _RETENTION_MS + 1})
            raise
        if expired:
            # A new visit can mask an expiry in the next reported count.
            # Invalidate in-flight results across every view of the old revision.
            self._change()
        if op == "rebuild":
            require(session.scopes[m["view"]] == "*")
            self.memory.rebuild()
            self._change()
            return {}
        if op == "status":
            return dict(revision=self.state["revision"], paused=self.state["paused"],
                        sites=[dict(host=h, enabled=h in active,
                                    **({"since": active[h]["since"], "count": self.memory.count(h)}
                                       if h in active else {})) for h in HOSTS])
        if op == "bind":
            view, scope = m["view"], m["scope"]
            require(_ID.fullmatch(view) and view not in session.scopes and scope in (*HOSTS, "*", ""))
            require(len(session.scopes) < 64)
            session.scopes[view] = scope
            return {}
        if op == "release":
            session.scopes.pop(m["view"], None)
            session.cards.pop(m["view"], None)
            return {}
        if op == "observe":
            host, page = check_page(m)
            require(host in active and not self.state["paused"] and type(m["revision"]) is int
                    and m["revision"] == self.state["revision"])
            require(_ID.fullmatch(m["event"]))
            self.memory.remember(event=m["event"], at=now, **page)
            return {}
        if op == "verify":
            expiry, card = session.openings.pop(m["key"])
            host, page = check_page(m)
            require(time.monotonic() < expiry and host in active and self.memory.valid(card["event"]))
            require(card["url"] == page["url"])
            if any(card[k] != page[k] for k in ("title", "paragraphs")):
                return {"landing": "changed"}
            i = card["index"]
            parts = page["paragraphs"]
            if card.get("titleOnly") or parts.count(parts[i]) != 1:
                return {"landing": "unknown"}
            return {"landing": "located", "index": i}

        view = m["view"]
        scope = session.scopes[view]
        allowed = [h for h in active if scope in (h, "*")]
        if op == "grant":
            host = m["host"]
            require(host in HOSTS and scope in (host, "*") and _ID.fullmatch(m["epoch"]))
            require(proof[host] == m["epoch"])
            if host in grants:
                require(grants[host]["epoch"] == m["epoch"])
            else:
                grants[host] = {"epoch": m["epoch"], "since": now}
                self._change()
            return {}
        if op == "search":
            session.cards.pop(view, None)
            require(allowed and m["period"] in ("auto", "all", "week", "today"))
            query = text(m["query"], 160)
            result = self.memory.search(hosts=allowed, query=query, period=m["period"], now=now)
            cards = {}
            public = []
            for card in result["cards"]:
                key = secrets.token_hex(16)
                cards[key] = card
                quote = card["title"] if card.get("titleOnly") else card["paragraphs"][card["index"]]
                public.append(dict(key=key, url=card["url"], title=card["title"], at=card["at"],
                                   quote=quote, within=card["within"]))
            session.cards[view] = time.monotonic() + _TTL, cards
            uncovered = result["period"] in ("today", "week") and all(
                active[h]["since"] >= result["end"] for h in allowed)
            result.update(cards=public, query=query, uncovered=uncovered)
            return {"result": result, "ttlMs": _TTL * 1000}
        if op == "open":
            deadline, cards = session.cards[view]
            key = m["key"]
            card = cards.pop(key)
            require(time.monotonic() < deadline and _ARTICLE.fullmatch(card["url"])[1] in allowed)
            require(self.memory.valid(card["event"]))
            session.openings.clear()
            session.openings[key] = time.monotonic() + 15, card
            return {"url": card["url"]}
        require(scope == "*")
        if op == "pause":
            require(type(m["paused"]) is bool)
            self.state["paused"] = m["paused"]
            self._change()
        elif op == "forget":
            self._change(wipe_filter(m))
        else:
            raise ValueError("denied")
        return {}
