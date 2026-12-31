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

from . import HOSTS, coverage
from .memory import ARTICLE, PAGE_SIZE, InvalidSource, Memory, _RETENTION_MS, context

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
    match = ARTICLE.fullmatch(url)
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
        return dict(start=start, end=end)
    require(host or msg.get("all") is True)
    return dict(host=host)


def _load_state(db):
    """Reject incomplete access state before replaying any pending deletion."""
    try:
        state = json.loads(db.execute("SELECT data FROM settings WHERE id=1").fetchone()[0])
        require(type(state["revision"]) is int and state["revision"] >= 0)
        require(type(state["paused"]) is bool)
        require(state["pair"] is None or re.fullmatch("[a-f0-9]{64}", state["pair"]))
        require(isinstance(state["grants"], dict) and (not state["grants"] or state["pair"]))
        for host, grant in state["grants"].items():
            require(host in HOSTS and _ID.fullmatch(grant["epoch"]) and type(grant["since"]) is int)
            coverage.validate(grant, state["paused"])
        require(re.fullmatch("[a-f0-9]{32}", state["generation"]))
        wipe, target = state["wipe"], state["target"]
        if wipe is None:
            require(target is None)
        else:
            require(re.fullmatch("[a-f0-9]{32}", target) and target != state["generation"])
            require(isinstance(wipe, dict))
            if set(wipe) == {"host"}:
                require(wipe["host"] is None or wipe["host"] in HOSTS)
            elif set(wipe) == {"end"}:
                require(type(wipe["end"]) is int)  # original expiry cutoff
            else:
                require(set(wipe) == {"start", "end"} and wipe_filter(wipe) == wipe)
        return state
    except (ValueError, TypeError, KeyError, RecursionError):
        raise sqlite3.DatabaseError("invalid access state") from None


@dataclass
class Results:
    hosts: frozenset
    now: int
    boundary: tuple
    criteria: dict
    sources: list
    tickets: dict = field(default_factory=dict)
    used: set = field(default_factory=set)
    offset: int = 0
    cursor: str = ""

    def present(self, cards, offset):
        # Only the visible page has keys. Keep just the observation reference
        # behind each key; fetch the text again for inspection or handoff.
        self.tickets.clear()
        self.offset = offset
        self.cursor = secrets.token_hex(16)

        def excerpt(card):
            key = secrets.token_hex(16)
            parts = card.pop("paragraphs")
            title = card.pop("title")
            self.tickets[key] = card
            quote = title if card.get("titleOnly") else parts[card["index"]]
            item = dict(key=key, title=title, at=card["at"], quote=quote, within=card["within"])
            if card.get("titleOnly"):
                item["titleOnly"] = True
            if card["event"] in self.used:
                item["used"] = True
            return item

        public = []
        for card in cards:
            others = card.pop("alternates", [])
            item = dict(url=card["url"], **excerpt(card))
            if others:
                item.update(matchCount=card["matchCount"], alternates=[excerpt(v) for v in others])
            public.append(item)
        top = self.sources[offset:offset + 2]
        ambiguous = len(top) == 2 and top[0].rank[:2] == top[1].rank[:2]
        return dict(self.criteria, cards=public, ambiguous=ambiguous, page=offset // PAGE_SIZE + 1, cursor=self.cursor,
                    hasMore=offset + PAGE_SIZE < len(self.sources))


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
        access, articles = home / "access.db", home / "articles.db"
        existing = access.exists()
        if existing != articles.exists():
            raise sqlite3.DatabaseError("incomplete library")
        self.db = sqlite3.connect(access, check_same_thread=False)
        self.memory = None
        try:
            self.db.execute("PRAGMA secure_delete=ON")
            if existing:
                self.state = _load_state(self.db)
            self.memory = Memory(articles, tz=tz)
            generation = self.memory._generation()
            if existing:
                if generation not in (self.state["generation"], self.state["target"]):
                    raise sqlite3.DatabaseError("inconsistent library generation")
            else:
                self.db.execute("CREATE TABLE settings (id INTEGER PRIMARY KEY, data TEXT NOT NULL)")
                self._save(dict(pair=None, paused=False, grants={}, revision=0,
                                generation=generation, wipe=None, target=None))
        except Exception:
            if self.memory is not None:
                self.memory.close()
            self.db.close()
            raise

    def close(self):
        self.memory.close()
        self.db.close()

    def _save(self, state):
        with self.db:
            self.db.execute("REPLACE INTO settings VALUES(1,?)", (json.dumps(state),))
        self.state = state

    def _discard_tickets(self):
        for session in self.sessions.values():
            session.cards.clear()
            session.openings.clear()

    def _change(self, wipe=None, **changes):
        self._discard_tickets()
        updated = dict(self.state, revision=self.state["revision"] + 1, **changes)
        if wipe is None:
            self._save(updated)
            return
        if "host" in wipe or "start" in wipe:
            now = self.clock()
            updated["grants"] = {
                host: coverage.clear(grant, wipe, now) if wipe.get("host") in (None, host) else grant
                for host, grant in updated["grants"].items()
            }
        # Even if the first access write fails, keep this process locked.
        self.state = dict(updated, wipe=wipe, target=secrets.token_hex(16))
        self._finish_wipe()

    def _finish_wipe(self, *, replacing_with_all=False):
        state = self.state
        if state["wipe"] is None:
            return
        # Persist the cutoff even when the article store is temporarily
        # unreadable. A later clock rollback cannot undo this decision.
        self._save(state)
        generation = self.memory._generation()
        if generation == state["generation"]:
            # A damaged surviving version may prevent reindexing a partial wipe.
            # Only confirmed local maintenance may replace it with a full clear.
            if replacing_with_all:
                return
            self.memory._commit_wipe(state["wipe"], state["target"])
        elif generation != state["target"]:
            raise sqlite3.DatabaseError("inconsistent library generation")
        # If only the last access commit failed, retry it without a second wipe.
        self._save(dict(state, generation=state["target"], target=None, wipe=None))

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
        self._save(dict(self.state, pair=session.identity))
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
        except (sqlite3.Error, OSError) as error:
            self._discard_tickets()
            if isinstance(error, InvalidSource) and self.state["wipe"] is None:
                return {"ok": False, "error": "source"}
            return {"ok": False, "error": "storage"}

    def _handle(self, connection, m):
        op = m["op"]
        if op == "_disconnect":
            self.sessions.pop(connection, None)
            if self.pending and self.pending[0] == connection:
                self.pending = None
            return {}
        if connection.startswith("admin:"):
            require(op in ("forget", "unpair") and m.get("confirmed") is True)
            scope = {"host": None} if op == "unpair" else wipe_filter(m)
            self._finish_wipe(replacing_with_all=scope == {"host": None})
            if op == "unpair":
                self.sessions.clear()
                self.pending = None
                self._change(scope, grants={}, pair=None, paused=False)
            else:
                self._change(scope)
            return {}
        require(connection.startswith("browser:") and type(m["v"]) is int and m["v"] == 1
                and type(m["seq"]) is int)
        if op == "hello":
            require(connection not in self.sessions and m["seq"] == 0 and _ID.fullmatch(m["token"]))
            self._finish_wipe()
            identity = hashlib.sha256(m["token"].encode("ascii")).hexdigest()
            self.sessions[connection] = Session(identity)
            return dict(paired=self.state["pair"] == identity)
        session = self.sessions[connection]
        require(m["seq"] == session.seq + 1)
        session.seq += 1
        self._finish_wipe()
        if op in ("begin", "confirm"):
            return self._pair(connection, session, op)
        require(self.state["pair"] and hmac.compare_digest(session.identity, self.state["pair"]))
        require(op in ("status", "bind", "release", "observe", "verify", "grant", "search",
                       "page", "context", "history", "dismiss",
                       "open", "pause", "rebuild", "forget") and isinstance(m["proof"], dict))
        for host, epoch in m.get("removed", {}).items():
            grants = self.state["grants"]
            if host in grants and grants[host]["epoch"] == epoch:
                self._change({"host": host}, grants={h: g for h, g in grants.items() if h != host})
        now = self.clock()
        grants = {h: coverage.prune(g, now) for h, g in self.state["grants"].items()}
        try:
            expired = self.memory._has_expired(now)
        except (sqlite3.Error, OSError):
            # Save the original exclusive cutoff. The clock may have moved
            # backwards by the time the next request can finish this deletion.
            self._change({"end": now - _RETENTION_MS + 1}, grants=grants)
            raise
        if expired:
            # A new visit can mask an expiry in the next reported count.
            # Invalidate in-flight results across every view of the old revision.
            self._change({"end": now - _RETENTION_MS + 1}, grants=grants)
        elif grants != self.state["grants"]:
            # Never let a failed settings write precede the expiry lock.
            self._save(dict(self.state, grants=grants))
        proof = m["proof"]
        active = {h: g for h, g in grants.items() if proof.get(h) == g["epoch"]}
        if op == "rebuild":
            require(session.scopes[m["view"]] == "*" and active)
            self.memory.rebuild(hosts=list(active))
            self._change()
            return {}
        if op == "status":
            return dict(revision=self.state["revision"], paused=self.state["paused"], asOf=now,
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
        if op == "dismiss":
            session.cards.pop(view, None)
            return {}
        if op == "grant":
            host = m["host"]
            require(host in HOSTS and scope in (host, "*") and _ID.fullmatch(m["epoch"]))
            require(proof[host] == m["epoch"])
            if host in grants:
                require(grants[host]["epoch"] == m["epoch"])
            else:
                grant = {"epoch": m["epoch"], "since": now}
                if self.state["paused"]:
                    grant = coverage.toggle(grant, True, now)
                self._change(grants={**grants, host: grant})
            return {}
        if op == "search":
            session.cards.pop(view, None)
            require(allowed and m["period"] in ("auto", "all", "week", "today"))
            if "restrictTo" in m:
                require(scope == "*" and m["restrictTo"] in allowed)
                allowed = [m["restrictTo"]]
            query = text(m["query"], 160)
            sources = []
            boundary = self.memory.boundary()
            result = self.memory.search(hosts=allowed, query=query, period=m["period"], now=now,
                                        snapshot=sources)
            if "restrictTo" in m:
                result["restrictTo"] = m["restrictTo"]
            result["query"] = query
            coverage.describe(result, {h: active[h] for h in allowed}, now)
            # Coverage is independent of the search words. A visit in the
            # window disproves a total gap, even at a shared millisecond.
            if result["uncovered"] and any(self.memory.observed_during(
                    host, result["start"], min(now + 1, result["end"])) for host in allowed):
                result["uncovered"] = False
            cards = result.pop("cards")
            results = Results(frozenset(allowed), now, boundary, result, sources)
            session.cards[view] = time.monotonic() + _TTL, results
            return dict(result=results.present(cards, 0), ttlMs=_TTL * 1000, revision=self.state["revision"])
        if op in ("page", "context", "history", "open"):
            deadline, results = session.cards[view]
            if (time.monotonic() >= deadline or not results.hosts.issubset(allowed)
                    or now < results.now or self.memory.boundary()[0] != results.boundary[0]):
                session.cards.pop(view)
                raise ValueError("stale query")
            fields = {"cursor", "direction"} if op == "page" else {"key"}
            require(m.keys() <= {"v", "seq", "op", "view", "proof", "removed"} | fields)
            revision = self.state["revision"]
            if op == "page":
                require(m["cursor"] == results.cursor)
                offset = results.offset + {"next": PAGE_SIZE, "previous": -PAGE_SIZE}[m["direction"]]
                require(0 <= offset < len(results.sources))
                cards = self.memory.page(results.sources, offset)
                require(time.monotonic() < deadline)
                return dict(result=results.present(cards, offset), revision=revision)
            key = m["key"]
            card = results.tickets[key].copy()
            version = self.memory.read(card)
            if op != "open":
                evidence = (context(card, results.criteria["query"]) if op == "context" else
                            self.memory.history(card, version, results.criteria, results.now, results.boundary[1]))
                require(time.monotonic() < deadline)
                return {op: evidence, "revision": revision}
            require(card["event"] not in results.used and time.monotonic() < deadline)
            results.used.add(card["event"])
            session.openings.clear()
            session.openings[key] = time.monotonic() + 15, card
            return {"url": card["url"]}
        require(scope == "*")
        if op == "pause":
            require(type(m["paused"]) is bool)
            if self.state["paused"] != m["paused"]:
                self._change(paused=m["paused"], grants={
                    h: coverage.toggle(g, m["paused"], now) for h, g in grants.items()
                })
        elif op == "forget":
            self._change(wipe_filter(m))
        else:
            raise ValueError("denied")
        return {}
