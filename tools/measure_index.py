"""Synthetic in-memory cost of one permitted partition. No user store or network."""

import json
import gc
from pathlib import Path
import sqlite3
from statistics import median
import sys
from time import perf_counter_ns
import tracemalloc

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "native"))

from onceseen.memory import Memory, _index
from onceseen.service import Results


def measure(paragraph):
    host = "alpha.test"
    table = _index(host)
    memory = Memory(":memory:")
    db = memory._db
    samples = {}

    def timed(name, fn):
        start = perf_counter_ns()
        value = fn()
        samples.setdefault(name, []).append((perf_counter_ns() - start) / 1_000_000)
        return value

    def count():
        expected, = db.execute("SELECT count(*) FROM versions WHERE host=?", (host,)).fetchone()
        actual, = db.execute(f"SELECT count(*) FROM {table}").fetchone()
        if actual != expected or actual != 1000:
            raise AssertionError("unexpected synthetic corpus")

    def fts():
        with db:
            db.execute(f"INSERT INTO {table}({table}) VALUES('integrity-check')")

    def find():
        result = memory.search(hosts=[host], query="anchor997", period="all", now=2)
        if [card["event"] for card in result["cards"]] != ["997"]:
            raise AssertionError("wrong hit")

    try:
        for i in range(1000):
            memory.remember(event=str(i), url=f"https://{host}/articles/{i}", at=1,
                            title=f"记忆 anchor{i}", paragraphs=[paragraph])
        for _ in range(5):
            timed("count", count)
            timed("fts", fts)
            memory._checked.clear()  # Only clear validation state. Keep the same in-memory pages.
            timed("first", find)
            timed("repeat", find)
        return {label: round(median(values), 3) for label, values in samples.items()}
    finally:
        memory.close()


def measure_versions(paragraph):
    """One broad clue. Count matching versions without retaining every body."""
    host = "alpha.test"
    memory = Memory(":memory:")

    def search():
        snapshot = []
        result = memory.search(hosts=[host], query="记忆", period="all", now=5, snapshot=snapshot)
        cards = result["cards"]
        if len({c["url"] for c in cards}) != 3 or len(cards) != 3:
            raise AssertionError("expected three distinct sources")
        for card in cards:
            versions = [card, *card["alternates"]]
            if card["matchCount"] != 4 or [v["at"] for v in versions] != [4, 3, 2]:
                raise AssertionError("wrong version count or ranking")
        session = Results(frozenset([host]), 5, memory.boundary(), dict(query="记忆"), snapshot)
        session.present(cards, 0)
        return session

    try:
        for i in range(1000):
            for version in range(1, 5):
                memory.remember(event=f"{i}-{version}", url=f"https://{host}/articles/{i}", at=version,
                                title="记忆", paragraphs=[paragraph[:-1] + str(version)])
        search()  # Warm the index checks. Do not time tracing overhead.
        times, paging = [], []
        for _ in range(5):
            start = perf_counter_ns()
            session = search()
            times.append((perf_counter_ns() - start) / 1_000_000)
            start = perf_counter_ns()
            second = session.present(memory.page(session.sources, 3), 3)
            paging.append((perf_counter_ns() - start) / 1_000_000)
            assert second["page"] == 2 and len(session.tickets) == 9
            del session, second
        gc.collect()
        tracemalloc.start()
        try:
            session = search()
            assert len(session.sources) == 1000 and len(session.tickets) == 9
            gc.collect()
            retained, peak = tracemalloc.get_traced_memory()
            del session
            gc.collect()
            released = tracemalloc.get_traced_memory()[0]
        finally:
            tracemalloc.stop()
        return {"median_ms": round(median(times), 3), "page_ms": round(median(paging), 3),
                "python_peak_bytes": peak, "retained_bytes": retained, "after_release_bytes": released}
    finally:
        memory.close()


if __name__ == "__main__":
    # Same number of characters. Vary the number of distinct terms in each article.
    repeated = "图二把长期记忆分为三类。" * 80
    varied = "".join(chr(0x4e00 + i) for i in range(len(repeated)))
    print(json.dumps(dict(sqlite=sqlite3.sqlite_version, chars=len(repeated),
                          repeated_ms=measure(repeated), varied_ms=measure(varied),
                          broad=measure_versions(repeated))))
