"""Local memory for one paired service. All calls are serialized by that service."""

import hashlib
import json
import re
import sqlite3
import unicodedata
from datetime import datetime, time, timedelta, tzinfo
from pathlib import Path
from urllib.parse import urlsplit


_RETENTION_MS = 30 * 86_400_000
_HAN = r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af]"
_WORDS = re.compile(f"({_HAN}+)|[a-z0-9]+(?:\\+\\+|#)?")
_QUOTES = re.compile(r'“([^”]+)”|"([^"]+)"')
_WHEN = re.compile(r"(只|仅)?(?:限|看|查|搜|查询|搜索)?(上周|上星期|今天|今日)的?")


def _normal(text):
    return unicodedata.normalize("NFKC", text).casefold()


def _tokens(text):
    # Keep the source text intact. Positions in this derived column are not DOM offsets.
    for word in _WORDS.finditer(_normal(text)):
        han = word.group(1)
        if han:
            for i in range(len(han) - 1):
                yield han[i:i + 2]
        else:
            yield word.group()


def _window(period, text, now, tz):
    if period == "auto":
        match = _WHEN.search(_QUOTES.sub("", text))
        if not match:
            period = "all"
        elif match[2] in ("今天", "今日"):
            period = "today"
        else:
            period = "week" if match[1] else "prefer"
    if period == "all":
        return period, None, None
    if period not in ("week", "today", "prefer"):
        raise ValueError("invalid period")
    today = datetime.fromtimestamp(now // 1000, tz).date()
    start = today if period == "today" else today - timedelta(days=today.weekday() + 7)
    end = start + timedelta(days=1 if period == "today" else 7)

    # Convert each civil midnight separately, including across a DST boundary.
    def midnight(day):
        return int(datetime.combine(day, time.min, tz).timestamp()) * 1000

    return period, midnight(start), midnight(end)


def _index(host):
    # SQLite identifiers cannot be bound. Only hex digits enter the identifier.
    return "fts_" + hashlib.sha256(host.encode()).hexdigest()


def _add_terms(db, table, version, title, paragraphs):
    terms = set(_tokens(title))
    for paragraph in paragraphs:
        terms.update(_tokens(paragraph))
    db.execute(f"INSERT INTO {table}(rowid, terms) VALUES (?, ?)", (version, " ".join(sorted(terms))))


def _create_index(db, table):
    db.execute(f"CREATE VIRTUAL TABLE {table} USING fts5(terms, detail=none)")
    db.execute(f"INSERT INTO {table}({table}, rank) VALUES ('secure-delete', 1)")


def _match(words, phrases, title, paragraphs):
    # FTS is candidate generation only. Recheck quoted phrases and exact tokens on
    # this version. A clue may cross sections, but a quoted sentence may not.
    normalized = [_normal(text) for text in [title, *paragraphs]]
    if any(not any(phrase in part for part in normalized) for phrase in phrases):
        return None
    hits = [words.intersection(_tokens(text)) for text in normalized]
    matched = set().union(*hits)
    # One shared three-character suffix (e.g. 长期记忆 vs 短期记忆)
    # already contributes two overlapping bigrams. Require one more clue
    # for a longer search. Keep one- and two-term searches possible.
    if len(matched) < min(3, len(words)):
        return None
    index = max(range(len(paragraphs)), key=lambda i: (
        sum(p in normalized[i + 1] for p in phrases), len(hits[i + 1])
    ))
    title_only = (matched == hits[0] and hits[index + 1] != matched) or (
        bool(phrases) and not any(p in normalized[index + 1] for p in phrases)
    )
    return len(matched), index, title_only


class Memory:
    """The caller supplies permitted hosts and trusted UTC milliseconds.

    Call expire with the service clock before using count or valid. Search also
    expires entries itself. A service lock must cover expiry through consumption.
    """

    def __init__(self, db: Path, *, tz: tzinfo | None = None):
        self._tz = tz
        self._db = conn = sqlite3.connect(db, check_same_thread=False)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA temp_store=MEMORY")
            conn.execute("PRAGMA secure_delete=ON")
            conn.execute("PRAGMA journal_mode=DELETE")
            schema = conn.execute("PRAGMA user_version").fetchone()[0]
            if schema == 0 and not conn.execute("SELECT 1 FROM sqlite_schema LIMIT 1").fetchone():
                conn.executescript("""
                    BEGIN IMMEDIATE;
                    CREATE TABLE versions (
                        id INTEGER PRIMARY KEY, host TEXT NOT NULL, url TEXT NOT NULL,
                        title TEXT NOT NULL, body TEXT NOT NULL, fingerprint BLOB NOT NULL,
                        UNIQUE(url, fingerprint)
                    );
                    CREATE INDEX by_host ON versions(host);
                    CREATE TABLE events (
                        event TEXT PRIMARY KEY NOT NULL, at INTEGER NOT NULL,
                        version INTEGER NOT NULL REFERENCES versions(id)
                    );
                    CREATE INDEX by_time ON events(at);
                    CREATE INDEX by_version ON events(version, at);
                    PRAGMA user_version=1;
                    COMMIT;
                """)
            elif schema != 1:
                raise sqlite3.DatabaseError("unsupported memory schema")
        except Exception:
            conn.close()
            raise

    def close(self):
        self._db.close()

    def count(self, host: str) -> int:
        return self._db.execute("""
            SELECT count(*) FROM events JOIN versions ON version=id WHERE host=?
        """, (host,)).fetchone()[0]

    def valid(self, event: str) -> bool:
        return self._db.execute("SELECT 1 FROM events WHERE event=?", (event,)).fetchone() is not None

    def remember(self, *, event: str, url: str, at: int, title: str, paragraphs: list[str]):
        host = urlsplit(url).hostname
        if not host or not paragraphs or not event:
            raise ValueError("missing required fields")
        body = json.dumps(paragraphs, ensure_ascii=False, separators=(",", ":"))
        fingerprint = hashlib.sha256((title + "\0" + body).encode()).digest()
        with self._db as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT id FROM versions WHERE url=? AND fingerprint=?",
                             (url, fingerprint)).fetchone()
            seen = db.execute("SELECT version FROM events WHERE event=?", (event,)).fetchone()
            if seen:
                if not row or seen[0] != row[0]:
                    raise ValueError("conflicting event")
                return  # A replay never renews the first observation.
            if row:
                version = row[0]
            else:
                table = _index(host)
                if not db.execute("SELECT 1 FROM versions WHERE host=? LIMIT 1", (host,)).fetchone():
                    _create_index(db, table)
                version = db.execute("""
                    INSERT INTO versions(host,url,title,body,fingerprint) VALUES (?,?,?,?,?)
                """, (host, url, title, body, fingerprint)).lastrowid
                _add_terms(db, table, version, title, paragraphs)
            db.execute("INSERT INTO events VALUES (?,?,?)", (event, at, version))

    def _reindex(self, host):
        table = _index(host)
        self._db.execute(f"DROP TABLE IF EXISTS {table}")
        rows = self._db.execute("SELECT id,title,body FROM versions WHERE host=?", (host,))
        for i, (version, title, body) in enumerate(rows):
            if i == 0:
                _create_index(self._db, table)
            _add_terms(self._db, table, version, title, json.loads(body))

    def rebuild(self):
        with self._db as db:
            db.execute("BEGIN IMMEDIATE")
            hosts = db.execute("SELECT DISTINCT host FROM versions").fetchall()
            for (host,) in hosts:
                self._reindex(host)

    def forget(self, *, host: str | None = None, start: int | None = None, end: int | None = None):
        """Intersect exact host and [start, end). No filters clears the whole library."""
        if start is not None and end is not None and start >= end:
            raise ValueError("invalid deletion window")
        with self._db as db:
            db.execute("""
                DELETE FROM events WHERE (:start IS NULL OR at >= :start)
                AND (:end IS NULL OR at < :end)
                AND (:host IS NULL OR version IN (SELECT id FROM versions WHERE host=:host))
            """, {"host": host, "start": start, "end": end})
            removed = db.execute("""
                DELETE FROM versions WHERE NOT EXISTS (SELECT 1 FROM events WHERE version=id)
                RETURNING host
            """).fetchall()
            # Replacing the affected partitions removes derived postings as well
            # as source text. Failure rolls back the entire deletion.
            for affected in {row[0] for row in removed}:
                self._reindex(affected)

    def expire(self, now: int):
        cutoff = now - _RETENTION_MS
        if self._db.execute("SELECT 1 FROM events WHERE at<=? LIMIT 1", (cutoff,)).fetchone():
            self.forget(end=cutoff + 1)
            return True
        return False

    def search(self, *, hosts: list[str], query: str, now: int, period: str) -> dict:
        self.expire(now)
        text = _normal(query)
        period, start, end = _window(period, text, now, self._tz)
        result = dict(cards=[], ambiguous=False, period=period, start=start, end=end)
        phrases = [a or b for a, b in _QUOTES.findall(text)]
        words = set(_tokens(" ".join(phrases) if phrases else _WHEN.sub(" ", text)))
        # In a long descriptive query, 记忆的… contributes 忆的 regardless of
        # topic. Do not let that boundary supply the deciding clue. Keep
        # short and explicitly quoted input literal.
        if not phrases and len(words) > 3:
            informative = {word for word in words if "的" not in word}
            if len(informative) >= 3:
                words = informative
        if not words:
            return result
        if len(words) > 128:
            raise ValueError("query too long")
        # Only bounded, quoted tokens from our tokenizer enter MATCH. No query
        # strings, answers, or snippets are persisted.
        expression = " OR ".join(f'"{word}"' for word in sorted(words))
        params = dict(terms=expression, now=now, start=start, end=end, hard=period in ("week", "today"))
        best = {}
        for host in set(hosts):
            if not self._db.execute("SELECT 1 FROM versions WHERE host=? LIMIT 1", (host,)).fetchone():
                continue
            table = _index(host)
            # Repeated visits to a version share the text. Read it once, paired
            # with its best eligible observation, never the date of another version.
            rows = self._db.execute(f"""
                SELECT v.url,v.title,v.body,e.at,e.event FROM {table}(:terms) AS f
                JOIN versions AS v ON v.id=f.rowid
                JOIN events AS e ON e.rowid=(
                    SELECT rowid FROM events
                    WHERE version=v.id AND at<=:now
                      AND (NOT :hard OR (at>=:start AND at<:end))
                    ORDER BY (at>=:start AND at<:end) DESC, at DESC, event DESC
                    LIMIT 1
                )
                WHERE v.host=:host
            """, {**params, "host": host})
            for row in rows:
                paragraphs = json.loads(row["body"])
                match = _match(words, phrases, row["title"], paragraphs)
                if not match:
                    continue
                score, index, title_only = match
                at, url = row["at"], row["url"]
                within = start is None or start <= at < end
                rank = (score, within, at, url, row["event"])
                if url not in best or rank > best[url][0]:
                    card = dict(event=row["event"], url=url, at=at, within=within,
                                title=row["title"], paragraphs=paragraphs, index=index)
                    if title_only:
                        card.update(titleOnly=True, index=0)
                    best[url] = (rank, card)
                    # Retain full paragraphs only for the three leading sources.
                    if len(best) > 3:
                        del best[min(best, key=lambda source: best[source][0])]
        winners = sorted(best.values(), key=lambda pair: pair[0], reverse=True)
        result["cards"] = [card for _, card in winners]
        result["ambiguous"] = len(winners) >= 2 and winners[0][0][:2] == winners[1][0][:2]
        return result
