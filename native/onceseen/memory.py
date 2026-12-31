"""Local memory for one paired service. All calls are serialized by that service."""

import hashlib
import json
import re
import sqlite3
import unicodedata
from bisect import insort
from dataclasses import dataclass, field
from datetime import datetime, time, timedelta, tzinfo
from heapq import nlargest
from pathlib import Path


_RETENTION_MS = 30 * 86_400_000
ARTICLE = re.compile(r"https://(alpha\.test|beta\.test)/articles/[0-9]{1,16}")
_HAN = r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af]"
_WORDS = re.compile(f"({_HAN}+)|[a-z0-9]+(?:\\+\\+|#)?")
_QUOTES = re.compile(r'“([^”]+)”|"([^"]+)"')
_WHEN = re.compile(r"(只|仅)?(?:限|看|查|搜|查询|搜索)?(上周|上星期|今天|今日)的?")
_PREFACE = re.compile(r"^\s*(?:我)?(?:好像|记得|似乎)(?:打开|看|读|浏览)(?:了|过)")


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


def _fingerprint(title, body):
    return hashlib.sha256((title + "\0" + body).encode()).digest()


class InvalidSource(sqlite3.DatabaseError):
    """An index rebuild cannot restore the evidence from this record."""


@dataclass(slots=True)
class _Source:
    count: int = 0
    matches: list = field(default_factory=list)

    @property
    def rank(self):
        return self.matches[-1][0]

    def add(self, rank, version, index, title_only):
        self.count += 1
        insort(self.matches, (rank, version, index, title_only))
        if len(self.matches) > 3:
            self.matches.pop(0)


def _paragraphs(host, row):
    address = row["url"]
    match = isinstance(address, str) and ARTICLE.fullmatch(address)
    title, body = row["title"], row["body"]
    if (not match or match[1] != host or not isinstance(title, str) or not isinstance(body, str)
            or _fingerprint(title, body) != row["fingerprint"]):
        raise InvalidSource("inconsistent source version")
    try:
        parts = json.loads(body)
    except (ValueError, RecursionError):
        raise InvalidSource("invalid source text") from None
    if not isinstance(parts, list) or not parts or not all(isinstance(p, str) for p in parts):
        raise InvalidSource("invalid source paragraphs")
    return parts


def _terms(title, paragraphs):
    terms = set(_tokens(title))
    for paragraph in paragraphs:
        terms.update(_tokens(paragraph))
    return " ".join(sorted(terms))


def _add_terms(db, table, version, title, paragraphs):
    db.execute(f"INSERT INTO {table}(rowid, terms) VALUES (?, ?)", (version, _terms(title, paragraphs)))


def _check_index(db, host, table):
    # FTS5 checks its postings against its own copy of the terms. Updating
    # both together can still lose a source, or give one version another's terms.
    db.execute(f"INSERT INTO {table}({table}) VALUES('integrity-check')")
    count = db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
    rows = db.execute(f"""
        SELECT v.url,v.title,v.body,v.fingerprint,f.terms,
               EXISTS(SELECT 1 FROM events WHERE version=v.id) AS observed
        FROM versions AS v LEFT JOIN {table} AS f ON f.rowid=v.id
        WHERE v.host=?
    """, (host,))
    for row in rows:
        if not row["observed"] or row["terms"] != _terms(row["title"], _paragraphs(host, row)):
            raise sqlite3.DatabaseError("inconsistent index")
        count -= 1
    if count:
        raise sqlite3.DatabaseError("unexpected index entries")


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
        self._checked = {}
        creating = str(db) == ":memory:" or not Path(db).exists()
        self._db = conn = sqlite3.connect(db, check_same_thread=False)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA temp_store=MEMORY")
            conn.execute("PRAGMA secure_delete=ON")
            schema = conn.execute("PRAGMA user_version").fetchone()[0]
            if creating and schema == 0 and not conn.execute("SELECT 1 FROM sqlite_schema LIMIT 1").fetchone():
                conn.execute("PRAGMA journal_mode=DELETE")
                conn.executescript("""
                    BEGIN IMMEDIATE;
                    CREATE TABLE library (
                        id INTEGER PRIMARY KEY CHECK(id=1), generation TEXT NOT NULL
                    );
                    INSERT INTO library VALUES(1, lower(hex(randomblob(16))));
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
                    PRAGMA user_version=2;
                    COMMIT;
                """)
            elif schema != 2:
                raise sqlite3.DatabaseError("unsupported memory schema")
        except Exception:
            conn.close()
            raise

    def close(self):
        self._db.close()

    def _generation(self):
        row = self._db.execute("SELECT generation FROM library WHERE id=1").fetchone()
        if not row or not isinstance(row[0], str) or not re.fullmatch("[a-f0-9]{32}", row[0]):
            raise sqlite3.DatabaseError("missing library generation")
        return row[0]

    def _commit_wipe(self, scope, generation):
        # The update starts the same SQLite transaction that forget commits.
        # The outer guard rolls it back even if forget fails before its first SQL.
        with self._db as db:
            db.execute("UPDATE library SET generation=? WHERE id=1", (generation,))
            self.forget(**scope)

    def count(self, host: str) -> int:
        return self._db.execute("""
            SELECT count(*) FROM events JOIN versions ON version=id WHERE host=?
        """, (host,)).fetchone()[0]

    def valid(self, event: str) -> bool:
        return self._db.execute("SELECT 1 FROM events WHERE event=?", (event,)).fetchone() is not None

    def remember(self, *, event: str, url: str, at: int, title: str, paragraphs: list[str]):
        match = ARTICLE.fullmatch(url)
        if not match or not paragraphs or not event:
            raise ValueError("missing required fields")
        host = match[1]
        body = json.dumps(paragraphs, ensure_ascii=False, separators=(",", ":"))
        fingerprint = _fingerprint(title, body)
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
        self._checked.pop(host, None)
        table = _index(host)
        self._db.execute(f"DROP TABLE IF EXISTS {table}")
        rows = self._db.execute("SELECT id,url,title,body,fingerprint FROM versions WHERE host=?", (host,))
        for i, row in enumerate(rows):
            if i == 0:
                _create_index(self._db, table)
            _add_terms(self._db, table, row["id"], row["title"], _paragraphs(host, row))

    def rebuild(self, *, hosts=None):
        with self._db as db:
            db.execute("BEGIN IMMEDIATE")
            if hosts is None:
                db.execute("DELETE FROM versions WHERE NOT EXISTS (SELECT 1 FROM events WHERE version=id)")
                hosts = [row[0] for row in db.execute("SELECT DISTINCT host FROM versions")]
                self._drop_orphans({_index(host) for host in hosts})
            else:
                # A browser repair covers only grants proven for this request.
                db.executemany("""
                    DELETE FROM versions WHERE host=? AND NOT EXISTS (SELECT 1 FROM events WHERE version=id)
                """, [(host,) for host in hosts])
            for host in hosts:
                self._reindex(host)

    def _drop_orphans(self, live):
        self._checked.clear()
        tables = self._db.execute("""
            SELECT name FROM sqlite_schema WHERE type='table' AND sql LIKE 'CREATE VIRTUAL TABLE%fts5%'
        """).fetchall()
        for (name,) in tables:
            if re.fullmatch("fts_[a-f0-9]{64}", name) and name not in live:
                self._db.execute(f"DROP TABLE {name}")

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
            affected_hosts = {row[0] for row in removed}
            if host is not None and start is None and end is None:
                affected_hosts.add(host)
            for affected in affected_hosts:
                self._reindex(affected)
            if host is None and start is None and end is None:
                self._drop_orphans(set())

    def _has_expired(self, now):
        return self._db.execute("SELECT 1 FROM events WHERE at<=? LIMIT 1",
                                (now - _RETENTION_MS,)).fetchone() is not None

    def expire(self, now: int):
        if self._has_expired(now):
            self.forget(end=now - _RETENTION_MS + 1)
            return True
        return False

    def search(self, *, hosts: list[str], query: str, now: int, period: str) -> dict:
        self.expire(now)
        text = _normal(query)
        period, start, end = _window(period, text, now, self._tz)
        result = dict(cards=[], ambiguous=False, period=period, start=start, end=end)
        phrases = [a or b for a, b in _QUOTES.findall(text)]
        clues = " ".join(phrases) if phrases else _WHEN.sub(" ", text)
        words = set(_tokens(clues))
        # In a long descriptive query, 记忆的… contributes 忆的 regardless of
        # topic. Do not let that boundary supply the deciding clue. Keep
        # short and explicitly quoted input literal.
        if not phrases and len(words) > 3:
            # Only strip a leading recollection such as “好像打开了”. An
            # article can legitimately be about 打开, even in a long query.
            informative = {word for word in _tokens(_PREFACE.sub("", clues)) if "的" not in word}
            if len(informative) >= 3:
                words = informative
        if not words or len(words) > 128:
            # No MATCH will be issued. An empty answer would imply we searched.
            return dict(result, guidance="shorten" if words else "addWords")
        # Only bounded, quoted tokens from our tokenizer enter MATCH. No query
        # strings, answers, or snippets are persisted.
        expression = " OR ".join(f'"{word}"' for word in sorted(words))
        params = dict(terms=expression, now=now, start=start, end=end, hard=period in ("week", "today"))
        # Hold one snapshot from validation through MATCH. Cache only a
        # successfully completed check, never the text or any search result.
        with self._db as db:
            db.execute("BEGIN")
            partitions = {}
            for host in set(hosts):
                table = _index(host)
                if db.execute("SELECT 1 FROM versions WHERE host=? LIMIT 1", (host,)).fetchone():
                    partitions[host] = table
                elif db.execute("SELECT 1 FROM sqlite_schema WHERE name=?", (table,)).fetchone():
                    # Empty hosts normally have no FTS table. A leftover would
                    # both retain terms and prevent the next first observation.
                    raise sqlite3.DatabaseError("orphan index")
            data_version = db.execute("PRAGMA data_version").fetchone()[0]
            for host, table in partitions.items():
                if self._checked.get(host) != data_version:
                    _check_index(db, host, table)
            groups = self._candidates(partitions, params, words, phrases)
            winners = nlargest(3, groups.values(), key=lambda group: group.rank)
            result["cards"] = [self._card(group) for group in winners]
            result["ambiguous"] = len(winners) >= 2 and winners[0].rank[:2] == winners[1].rank[:2]
        self._checked.update(dict.fromkeys(partitions, data_version))
        return result

    def _card(self, group):
        # Still in the search snapshot. Materialize only the leading versions
        # of the three winning sources.
        versions = []
        for rank, version, index, title_only in reversed(group.matches):
            _, within, at, url, event = rank
            row = self._db.execute("SELECT title,body FROM versions WHERE id=?", (version,)).fetchone()
            card = dict(event=event, url=url, at=at, within=within,
                        title=row["title"], paragraphs=json.loads(row["body"]), index=index)
            if title_only:
                card.update(titleOnly=True, index=0)
            versions.append(card)
        main, *others = versions
        if others:
            main.update(alternates=others, matchCount=group.count)
        return main

    def _candidates(self, partitions, params, words, phrases):
        start, end = params["start"], params["end"]
        best = {}
        for host, table in partitions.items():
            # Repeated visits to a version share the text. Read it once, paired
            # with its best eligible observation, never the date of another version.
            rows = self._db.execute(f"""
                SELECT v.id,v.url,v.title,v.body,v.fingerprint,e.at,e.event FROM {table}(:terms) AS f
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
                paragraphs = _paragraphs(host, row)
                match = _match(words, phrases, row["title"], paragraphs)
                if not match:
                    continue
                score, index, title_only = match
                at, url = row["at"], row["url"]
                within = start is None or start <= at < end
                rank = (score, within, at, url, row["event"])
                # A later edit may bring a URL back into the top three. Keep
                # lightweight references, not the bodies of all matching pages.
                best.setdefault(url, _Source()).add(rank, row["id"], index, title_only)
        return best
