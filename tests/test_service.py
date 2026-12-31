"""Synthetic requests at the serialized service boundary, without Chrome or IPC."""

import json
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from onceseen.service import Service


TZ = timezone(timedelta(hours=8))
NOW = int(datetime(2026, 12, 29, 12, tzinfo=TZ).timestamp() * 1000)
DAY = 86_400_000
ALPHA, BETA = "alpha.test", "beta.test"
FULL, POPUP = "a" * 32, "b" * 32
PAGE = dict(url="https://alpha.test/articles/17", title="给助手一段更长的过去",
            paragraphs=["Agent 如何保留以前的经历？", "图二把长期记忆分为三类。"])
OTHER = dict(url="https://beta.test/articles/42", title="另一篇", paragraphs=["灰鹭五八"])
DENIED = {"ok": False, "error": "denied"}
STORAGE = {"ok": False, "error": "storage"}
OK = {"ok": True}


class Browser:
    """One bridge. The trusted extension, not a page, supplies proof and scopes."""

    def __init__(self, service, profile="1", channel="primary"):
        self.handle = service.handle
        self.connection = "browser:" + channel
        self.proof = {}
        self.seq = 0
        self.hello = self.send("hello", token=profile * 32)

    def send(self, op, **kwargs):
        frame = {"v": 1, "seq": self.seq, "op": op, "proof": self.proof.copy(), **kwargs}
        self.seq += 1
        return self.handle(self.connection, frame)

    def approve(self):
        # Only the system confirmation callback runs concurrently.
        for _ in range(100):
            response = self.send("confirm")
            if "pairCode" not in response:
                return response
            threading.Event().wait(0.005)
        raise AssertionError("confirmation callback did not finish")

    def disconnect(self):
        self.handle(self.connection, {"op": "_disconnect"})


class ServiceTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.now = NOW
        self.start()
        self.addCleanup(lambda: self.svc.close())

    def start(self):
        self.svc = Service(self.home, lambda code: True, clock=lambda: self.now, tz=TZ)
        self.browser = Browser(self.svc)

    def restart(self):
        proof = self.browser.proof.copy()
        self.svc.close()
        self.start()
        self.assertTrue(self.browser.hello["paired"])
        self.browser.proof = proof
        self.bind()

    def bind(self):
        self.assertEqual(self.browser.send("bind", view=FULL, scope="*"), OK)
        self.assertEqual(self.browser.send("bind", view=POPUP, scope=ALPHA), OK)

    def grant(self, host=ALPHA, epoch="c" * 32):
        self.browser.proof[host] = epoch
        self.assertEqual(self.browser.send("grant", view=FULL, host=host, epoch=epoch), OK)

    def pair(self):
        self.assertFalse(self.browser.hello["paired"])
        self.assertRegex(self.browser.send("begin")["pairCode"], r"^[0-9]{6}$")
        self.assertEqual(self.browser.approve(), {"ok": True, "paired": True})
        self.bind()
        self.grant()

    def observe(self, event=1, page=PAGE, revision=None):
        if revision is None:
            revision = self.browser.send("status")["revision"]
        return self.browser.send("observe", event=f"{event:032x}", revision=revision, **page)

    def search(self, query="记忆", view=FULL, period="auto"):
        return self.browser.send("search", view=view, query=query, period=period)["result"]

    def open_first(self, view=FULL):
        card = self.search(view=view)["cards"][0]
        self.assertEqual(self.browser.send("open", view=view, key=card["key"]), {"ok": True, "url": PAGE["url"]})
        return card["key"]

    def test_pending_pair_cannot_be_taken_over_or_confirmed_by_another_connection(self):
        gate = threading.Event()
        self.addCleanup(gate.set)
        self.svc.confirm = lambda code: gate.wait(3)
        other = Browser(self.svc, "2", "other")
        original = self.browser.send("begin")
        self.assertEqual(other.send("begin"), DENIED)
        self.assertEqual(other.send("confirm"), DENIED)
        self.assertEqual(self.browser.send("confirm"), original)
        self.assertEqual(self.browser.send("status"), DENIED)
        gate.set()
        self.assertTrue(self.browser.approve()["paired"])
        self.assertEqual(other.send("status"), DENIED)
        self.assertEqual(other.send("begin"), DENIED)

    def test_decline_expiry_and_disconnect_cannot_leave_a_pair(self):
        self.svc.confirm = lambda code: False
        self.browser.send("begin")
        self.assertEqual(self.browser.approve(), DENIED)
        self.svc.confirm = lambda code: True
        with patch("onceseen.service.time.monotonic", return_value=100):
            self.browser.send("begin")
        with patch("onceseen.service.time.monotonic", return_value=191):
            self.assertEqual(self.browser.send("confirm"), DENIED)
        self.browser.send("begin")
        self.browser.disconnect()
        self.browser = Browser(self.svc)
        self.assertEqual(self.browser.send("confirm"), DENIED)
        self.pair()

    def test_invalid_protocol_sequence_replay_and_wrong_profile_do_not_mutate(self):
        for bad in ({"v": 2}, {"v": True}, {"v": 1.0}, {"seq": False}, {"token": "too-short"}):
            request = {"op": "hello", "v": 1, "seq": 0, "token": "f" * 32, **bad}
            self.assertEqual(self.svc.handle("browser:bad", request), DENIED)
        self.pair()
        self.assertEqual(self.observe(), OK)
        thief = Browser(self.svc, "2", "other")
        for op in ["status", "unpair", "forget", "bind", "open", "observe", "search"]:
            with self.subTest(op=op):
                self.assertEqual(thief.send(op, view=FULL, scope="*", confirmed=True, all=True,
                                            proof=self.browser.proof, removed=self.browser.proof), DENIED)
        old = dict(op="forget", v=1, seq=self.browser.seq - 1, view=FULL, all=True,
                   proof=self.browser.proof)
        self.assertEqual(self.svc.handle(self.browser.connection, old), DENIED)
        self.assertEqual(self.svc.handle("page:forged", {**old, "confirmed": True}), DENIED)
        self.assertEqual(self.search()["cards"][0]["url"], PAGE["url"])

    def test_first_day_records_service_time_and_exposes_only_the_matched_excerpt(self):
        self.pair()
        self.assertEqual(self.search()["cards"], [])
        self.assertTrue(self.search(period="week")["uncovered"])
        rev = self.browser.send("status")["revision"]
        self.assertEqual(self.observe(revision=rev - 1), DENIED)
        self.assertEqual(self.observe(revision=True), DENIED)
        self.assertEqual(self.observe(revision=float(rev)), DENIED)
        self.assertEqual(self.browser.send("observe", event="d" * 32, revision=rev,
                                           at=NOW - 5 * DAY, **PAGE), OK)
        card = self.search()["cards"][0]
        self.assertEqual(card["at"], NOW)
        self.assertEqual(card["quote"], PAGE["paragraphs"][1])
        self.assertNotIn("paragraphs", card)
        self.assertNotIn("event", card)
        self.assertEqual(self.search(period="week")["cards"], [])
        result = self.search("量子传感器", period="today")
        self.assertFalse(result["uncovered"])
        self.assertEqual(result["cards"], [])

    def test_fake_page_metadata_and_oversized_observations_are_denied(self):
        self.pair()
        for changes in ({"url": "https://alpha.test/account/1"}, {"url": PAGE["url"] + "?user=x"},
                        {"url": "https://alpha.test.other/articles/1"}, {"url": OTHER["url"]},
                        {"paragraphs": ["a" * 2001]}, {"paragraphs": ["x"] * 101},
                        {"paragraphs": ["x" * 2000] * 21}, {"paragraphs": ["\x00"]},
                        {"paragraphs": []}, {"title": "  "}):
            self.assertEqual(self.observe(page={**PAGE, **changes}), DENIED)
        self.assertEqual(self.search()["cards"], [])
        self.assertEqual(self.observe(), OK)

    def test_popup_cannot_borrow_scope_or_open_a_full_page_result(self):
        self.pair()
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(2, OTHER), OK)
        card = self.search("灰鹭五八")["cards"][0]
        self.assertEqual(card["url"], OTHER["url"])
        self.assertEqual(self.browser.send("bind", view=POPUP, scope="*"), DENIED)
        result = self.browser.send("search", query="灰鹭五八", view=POPUP, host=BETA,
                                   period="all", scope="*")["result"]
        self.assertEqual(result["cards"], [])
        self.assertEqual(self.browser.send("open", key=card["key"], view=POPUP), DENIED)
        self.assertEqual(self.browser.send("forget", view=POPUP, all=True), DENIED)
        self.assertEqual(self.browser.send("pause", view=POPUP, paused=True), DENIED)
        self.assertEqual(self.browser.send("open", key=card["key"], view=FULL)["url"], OTHER["url"])

    def test_missing_proof_locks_results_without_erasing_an_authorized_source(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        key = self.search()["cards"][0]["key"]
        status = self.browser.send("status", proof={})
        self.assertTrue(all(not s["enabled"] and "count" not in s for s in status["sites"]))
        self.assertEqual(self.browser.send("open", key=key, view=FULL, proof={}), DENIED)
        self.assertEqual(self.browser.send("search", view=FULL, proof={}, period="all", query="记忆"), DENIED)
        self.browser.disconnect()
        self.restart()
        self.assertEqual(self.browser.send("open", view=FULL, key=key), DENIED)
        self.assertEqual(len(self.search()["cards"]), 1)

    def test_selected_site_is_a_narrowing_filter_and_never_an_authority(self):
        self.now -= 5 * DAY
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.now = NOW
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(2, {**OTHER, "paragraphs": PAGE["paragraphs"]}), OK)
        old = self.search()["cards"][0]["key"]

        def find(host, *, period="all", view=FULL, **args):
            return self.browser.send("search", query="记忆", restrictTo=host, view=view, period=period, **args)

        result = find(ALPHA)["result"]
        self.assertEqual([card["url"] for card in result["cards"]], [PAGE["url"]])
        self.assertEqual(result["restrictTo"], ALPHA)
        self.assertEqual(self.browser.send("open", view=FULL, key=old), DENIED)
        self.assertTrue(find(BETA, period="week")["result"]["uncovered"])
        self.assertFalse(find(ALPHA, period="week")["result"]["uncovered"])
        self.assertEqual(find(BETA, view=POPUP), DENIED)
        self.assertEqual(find(BETA, proof={ALPHA: self.browser.proof[ALPHA]}), DENIED)
        for host in ("*", "", "alpha.test.invalid", [BETA]):
            self.assertEqual(find(host), DENIED)

    def test_version_keys_are_independent_single_use_and_bound_to_scope_and_revision(self):
        self.now -= 5 * DAY
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.now = NOW
        edit = {**PAGE, "title": "改稿", "paragraphs": ["这次只谈短期记忆。"]}
        self.assertEqual(self.observe(2, edit), OK)
        card, = self.search()["cards"]
        old, = card["alternates"]
        self.assertEqual(card["matchCount"], 2)
        self.assertEqual(set(old), {"key", "title", "at", "quote", "within"})
        self.assertEqual((old["at"], old["title"], old["quote"]),
                         (NOW - 5 * DAY, PAGE["title"], PAGE["paragraphs"][1]))
        self.assertNotEqual(old["key"], card["key"])
        for version, result in ((old, "changed"), (card, "located")):
            key = version["key"]
            self.assertEqual(self.browser.send("open", view=POPUP, key=key), DENIED)
            self.assertEqual(self.browser.send("open", view=FULL, key=key)["url"], PAGE["url"])
            self.assertEqual(self.browser.send("open", view=FULL, key=key), DENIED)
            self.assertEqual(self.browser.send("verify", key=key, **edit)["landing"], result)
        stale = self.search()["cards"][0]["alternates"][0]["key"]
        self.assertEqual(self.browser.send("forget", view=FULL, start=NOW - 6 * DAY, end=NOW), OK)
        self.assertEqual(self.browser.send("open", view=FULL, key=stale), DENIED)
        self.assertEqual(self.browser.send("rebuild", view=FULL), OK)
        remaining, = self.search()["cards"]
        self.assertEqual(remaining["quote"], edit["paragraphs"][0])
        self.assertNotIn("alternates", remaining)

    def test_ack_lost_then_regrant_rebuild_and_replay_old_revocation(self):
        self.pair()
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(), OK)
        self.assertEqual(self.observe(2, OTHER), OK)
        old_revision = self.browser.send("status")["revision"]
        old = {BETA: self.browser.proof.pop(BETA)}
        old_key = self.search()["cards"][0]["key"]
        self.restart()
        self.browser.send("status", removed=old)  # discard this response
        self.restart()
        self.assertTrue(self.browser.send("status", removed=old)["ok"])
        self.grant(BETA, "e" * 32)
        self.assertEqual(self.observe(3, OTHER, old_revision), DENIED)
        self.assertEqual(self.observe(4, {**OTHER, "paragraphs": ["白鹤六九"]}), OK)
        self.assertTrue(self.browser.send("status", removed=old)["ok"])
        self.assertEqual(self.browser.send("rebuild", view=FULL), OK)
        self.assertEqual(self.search("灰鹭五八")["cards"], [])
        self.assertEqual(self.search("白鹤六九")["cards"][0]["url"], OTHER["url"])
        self.assertEqual(self.browser.send("open", key=old_key, view=FULL), DENIED)
        self.assertEqual(self.search()["cards"][0]["url"], PAGE["url"])

    def test_pending_cleanup_blocks_reads_and_retries_after_restart(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        key = self.open_first()
        with patch.object(self.svc.memory, "forget", side_effect=sqlite3.OperationalError("synthetic")):
            self.assertEqual(self.browser.send("forget", view=FULL, host=ALPHA), STORAGE)
            self.assertEqual(self.browser.send("search", query="记忆", period="all", view=FULL), STORAGE)
        self.restart()
        self.assertEqual(self.browser.send("verify", key=key, **PAGE), DENIED)
        self.assertEqual(self.search()["cards"], [])
        self.assertEqual(self.browser.send("rebuild", view=FULL), OK)
        self.assertEqual(self.search()["cards"], [])

    def test_storage_retries_consume_sequence_but_never_restore_a_ticket(self):
        self.pair()
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(), OK)
        self.assertEqual(self.observe(2, OTHER), OK)
        opening = self.open_first(POPUP)
        key = self.search()["cards"][0]["key"]
        # A real read-only write failure, not a mocked successful deletion.
        self.svc.memory._db.execute("PRAGMA query_only=ON")
        self.assertEqual(self.browser.send("forget", view=FULL, host=ALPHA), STORAGE)
        self.assertEqual(self.browser.send("open", view=FULL, key=key), STORAGE)
        self.assertEqual(self.browser.send("status"), STORAGE)
        self.svc.memory._db.execute("PRAGMA query_only=OFF")
        self.assertTrue(self.browser.send("status")["ok"])
        self.assertEqual(self.browser.send("open", view=FULL, key=key), DENIED)
        self.assertEqual(self.browser.send("verify", key=opening, **PAGE), DENIED)
        self.assertEqual(self.search()["cards"], [])
        self.assertEqual(self.search("灰鹭五八")["cards"][0]["url"], OTHER["url"])

    def test_failed_access_write_blocks_a_new_connection_until_recovery(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.svc.db.execute("PRAGMA query_only=ON")
        self.assertEqual(self.browser.send("forget", view=FULL, all=True), STORAGE)
        self.assertEqual(self.svc.memory.count(ALPHA), 1)
        self.assertEqual(Browser(self.svc, channel="second").hello, STORAGE)
        self.svc.db.execute("PRAGMA query_only=OFF")
        self.assertEqual(self.search()["cards"], [])
        self.restart()
        self.assertEqual(self.search()["cards"], [])

    def test_lost_completion_retries_the_receipt_without_a_second_article_deletion(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        # Reject only the final access write, after articles and FTS committed.
        self.svc.db.execute("""
            CREATE TEMP TRIGGER stop_completion BEFORE INSERT ON settings
            WHEN json_extract(NEW.data, '$.wipe') IS NULL
            BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END
        """)
        self.assertEqual(self.browser.send("forget", view=FULL, host=ALPHA), STORAGE)
        self.assertEqual(self.svc.memory.count(ALPHA), 0)
        self.assertEqual(self.browser.send("status"), STORAGE)
        self.svc.db.execute("DROP TRIGGER stop_completion")
        with patch.object(self.svc.memory, "forget", side_effect=AssertionError("duplicate wipe")):
            self.assertEqual(self.search()["cards"], [])
        self.assertEqual(self.observe(2), OK)
        self.restart()
        self.assertEqual(len(self.search()["cards"]), 1)

    def test_failed_rebuild_disallows_previous_cards_and_pending_navigation(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        opening = self.open_first(POPUP)
        key = self.search()["cards"][0]["key"]
        self.svc.memory._db.execute("PRAGMA query_only=ON")
        self.assertEqual(self.browser.send("rebuild", view=FULL), STORAGE)
        self.svc.memory._db.execute("PRAGMA query_only=OFF")
        self.assertEqual(self.browser.send("open", view=FULL, key=key), DENIED)
        self.assertEqual(self.browser.send("verify", key=opening, **PAGE), DENIED)
        self.assertEqual(self.browser.send("rebuild", view=FULL), OK)
        self.assertEqual(self.search()["cards"][0]["url"], PAGE["url"])

    def test_repair_cannot_read_locked_sources_or_hide_an_incomplete_search(self):
        self.pair()
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(), OK)
        self.assertEqual(self.observe(2, OTHER), OK)
        self.assertEqual(self.search("灰鹭五八")["cards"][0]["url"], OTHER["url"])
        opening = self.open_first(POPUP)
        db = sqlite3.connect(self.home / "articles.db")
        try:
            with db:
                table, = db.execute("SELECT name FROM sqlite_schema WHERE sql LIKE 'CREATE VIRTUAL TABLE%fts5%' ORDER BY rowid DESC LIMIT 1").fetchone()
                db.execute(f"UPDATE {table} SET terms='wrong'")
        finally:
            db.close()
        # A healthy matching source must not disguise a broken second source.
        self.assertEqual(self.browser.send("search", query="记忆", period="all", view=FULL), STORAGE)
        self.assertEqual(self.browser.send("verify", key=opening, **PAGE), DENIED)
        self.assertEqual(self.search(view=POPUP)["cards"][0]["url"], PAGE["url"])
        self.assertEqual(self.browser.send("rebuild", view=POPUP), DENIED)
        beta_epoch = self.browser.proof.pop(BETA)
        self.assertEqual(self.browser.send("rebuild", view=FULL), OK)
        self.assertEqual(self.search()["cards"][0]["url"], PAGE["url"])
        self.browser.proof[BETA] = beta_epoch
        self.assertEqual(self.browser.send("search", query="灰鹭五八", period="all", view=FULL), STORAGE)
        self.assertEqual(self.browser.send("rebuild", view=FULL), OK)
        self.assertEqual(self.search("灰鹭五八")["cards"][0]["url"], OTHER["url"])

    def test_source_mismatch_cannot_be_repaired_or_disclosed_to_another_host(self):
        self.pair()
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(), OK)
        key = self.search(view=POPUP)["cards"][0]["key"]
        db = sqlite3.connect(self.home / "articles.db")
        try:
            with db:
                db.execute("UPDATE versions SET url=?", (OTHER["url"],))
        finally:
            db.close()
        error = {"ok": False, "error": "source"}
        self.assertEqual(self.browser.send("search", query="记忆", period="all", view=POPUP), error)
        self.assertEqual(self.browser.send("search", query="记忆", period="all", view=FULL), error)
        self.assertEqual(self.browser.send("open", view=POPUP, key=key), DENIED)
        self.assertEqual(self.browser.send("rebuild", view=FULL), error)
        self.assertEqual(self.svc.memory.count(ALPHA), 1)
        self.assertEqual(self.browser.send("forget", view=FULL, host=ALPHA), OK)
        self.assertEqual(self.search()["cards"], [])
        self.assertEqual(self.browser.send("rebuild", view=FULL, proof={}), DENIED)

    def assert_library_refused_unchanged(self):
        def snapshot():
            return {path.name: path.read_bytes() for path in self.home.iterdir()}
        before = snapshot()
        with self.assertRaises(sqlite3.DatabaseError):
            Service(self.home, lambda _: False).close()
        self.assertEqual(snapshot(), before)

    def test_losing_either_database_or_settings_must_not_initialize_a_new_library(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.svc.close()
        for name in ("articles.db", "access.db"):
            path = self.home / name
            data = path.read_bytes()
            path.unlink()
            self.assert_library_refused_unchanged()
            path.write_bytes(b"")
            self.assert_library_refused_unchanged()
            path.write_bytes(data)
        db = sqlite3.connect(self.home / "access.db")
        try:
            with db:
                db.execute("DELETE FROM settings")
        finally:
            db.close()
        self.assert_library_refused_unchanged()

    def test_restoring_one_database_after_a_wipe_never_reattaches_old_data(self):
        self.pair()
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(), OK)
        self.assertEqual(self.observe(2, OTHER), OK)
        access, articles = self.home / "access.db", self.home / "articles.db"
        old = {path: path.read_bytes() for path in (access, articles)}
        self.assertEqual(self.browser.send("forget", view=FULL, host=ALPHA), OK)
        self.svc.close()
        for path, data in old.items():
            current = path.read_bytes()
            path.write_bytes(data)
            self.assert_library_refused_unchanged()
            path.write_bytes(current)
        self.restart()
        self.assertEqual(self.browser.send("rebuild", view=FULL), OK)
        self.assertEqual(self.search()["cards"], [])
        self.assertEqual(self.search("灰鹭五八")["cards"][0]["url"], OTHER["url"])

    def test_restoring_pre_expiry_articles_and_rolling_back_the_clock_is_refused(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        path = self.home / "articles.db"
        before = path.read_bytes()
        self.now += 30 * DAY
        self.assertEqual(self.search()["cards"], [])
        self.svc.close()
        path.write_bytes(before)
        self.now = NOW
        self.assert_library_refused_unchanged()

    def test_malformed_pending_cleanup_cannot_become_an_unscoped_wipe(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.svc.close()
        db = sqlite3.connect(self.home / "access.db")
        try:
            with db:
                settings = json.loads(db.execute("SELECT data FROM settings").fetchone()[0])
                settings["wipe"] = {}
                settings["target"] = "1" * 32
                db.execute("UPDATE settings SET data=?", (json.dumps(settings),))
        finally:
            db.close()
        self.assert_library_refused_unchanged()

    def test_process_exit_on_each_side_of_article_commit_resumes_the_same_wipe(self):
        self.pair()
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(1, OTHER), OK)
        # Terminate without SQLite/Python shutdown or an acknowledgement. The
        # isolated child has only this temporary synthetic collection.
        script = """
import os, sys
from pathlib import Path
from onceseen.service import Service
svc = Service(Path(sys.argv[1]), lambda _: False)
forget = svc.memory.forget
def stop(**options):
    if sys.argv[2] == 'after':
        forget(**options)
    os._exit(73)
svc.memory.forget = stop
svc.handle('admin:local', dict(op='forget', confirmed=True, host='alpha.test'))
"""
        for event, phase in enumerate(("before", "after"), 2):
            with self.subTest(phase=phase):
                marker = "interruptedwipemarker"
                self.assertEqual(self.observe(event, {**PAGE, "paragraphs": [*PAGE["paragraphs"], marker]}), OK)
                self.svc.close()
                child = subprocess.run([sys.executable, "-B", "-c", script, self.home, phase],
                                       cwd=Path(__file__).resolve().parents[1] / "native", timeout=15)
                self.assertEqual(child.returncode, 73)
                db = sqlite3.connect(self.home / "articles.db")
                try:
                    self.assertEqual(db.execute("SELECT count(*) FROM events").fetchone()[0],
                                     2 if phase == "before" else 1)
                finally:
                    db.close()
                self.restart()
                self.assertEqual(self.browser.send("rebuild", view=FULL), OK)
                self.assertEqual(self.search()["cards"], [])
                self.assertEqual(self.search("灰鹭五八")["cards"][0]["url"], OTHER["url"])
                self.assertEqual({p.name for p in self.home.iterdir()}, {"articles.db", "access.db"})
                self.assertNotIn(marker.encode(), (self.home / "articles.db").read_bytes())

    def test_only_confirmed_admin_full_clear_can_replace_a_failed_partial_wipe(self):
        self.pair()
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(), OK)
        self.now += DAY
        self.assertEqual(self.observe(2, {**PAGE, "title": "新版"}), OK)
        self.assertEqual(self.observe(3, OTHER), OK)
        # The retained version cannot be reindexed. A partial deletion must
        # not turn into a successful full deletion by itself or on restart.
        with self.svc.memory._db as db:
            db.execute("UPDATE versions SET body='[]' WHERE title='新版'")
        admin = "admin:local"
        self.assertEqual(self.svc.handle(admin, dict(op="forget", confirmed=True, start=NOW, end=NOW + DAY)),
                         STORAGE)
        self.svc.close()
        self.start()
        self.assertEqual(self.browser.hello, STORAGE)
        self.assertEqual(self.svc.handle(admin, dict(op="forget", all=True)), DENIED)
        self.assertEqual(self.svc.handle(admin, dict(op="forget", confirmed=True, host=BETA)), STORAGE)
        self.assertEqual(self.svc.memory.count(ALPHA), 2)
        self.assertEqual(self.svc.memory.count(BETA), 1)
        self.assertEqual(self.svc.handle(admin, dict(op="forget", confirmed=True, all=True)), OK)
        self.browser.proof = {ALPHA: "c" * 32, BETA: "d" * 32}
        self.restart()
        sites = self.browser.send("status")["sites"]
        self.assertEqual({s["host"]: s["count"] for s in sites if s["enabled"]}, {ALPHA: 0, BETA: 0})

    def test_confirmed_full_clear_does_not_override_a_generation_mismatch(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        with patch.object(self.svc.memory, "forget", side_effect=sqlite3.OperationalError("full")):
            self.assertEqual(self.browser.send("forget", view=FULL, host=ALPHA), STORAGE)
        with self.svc.memory._db as db:
            db.execute("UPDATE library SET generation=lower(hex(randomblob(16)))")
        self.assertEqual(self.svc.handle("admin:local", dict(op="forget", confirmed=True, all=True)), STORAGE)
        self.assertEqual(self.svc.memory.count(ALPHA), 1)

    def test_wipe_after_disconnect_neither_lists_sites_nor_deletes_other_times(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.now += DAY
        self.assertEqual(self.observe(2), OK)
        self.browser.disconnect()
        admin = "admin:local"
        self.assertEqual(self.svc.handle(admin, dict(op="status", confirmed=True)), DENIED)
        wipe = dict(op="forget", start=NOW, end=NOW + DAY)
        self.assertEqual(self.svc.handle(admin, wipe), DENIED)
        self.assertEqual(self.svc.handle(admin, dict(wipe, confirmed=True, host=ALPHA)), DENIED)
        self.assertEqual(self.svc.memory.count(ALPHA), 2)
        self.assertEqual(self.svc.handle(admin, dict(wipe, confirmed=True)), OK)
        self.restart()
        self.assertEqual(self.svc.memory.count(ALPHA), 1)
        self.assertEqual(self.search()["cards"][0]["at"], NOW + DAY)
        self.assertEqual(self.svc.handle(admin, dict(op="unpair", confirmed=True)), OK)
        self.assertEqual(self.browser.send("status"), DENIED)
        self.browser = Browser(self.svc, "f", "replacement")
        self.pair()
        self.assertEqual(self.search()["cards"], [])

    def test_clearing_invalidates_late_observations_even_with_another_event_id(self):
        self.pair()
        rev = self.browser.send("status")["revision"]
        self.assertEqual(self.observe(revision=rev), OK)
        self.assertEqual(self.observe(revision=rev), OK)
        self.assertEqual(self.svc.memory.count(ALPHA), 1)
        key = self.open_first()
        self.assertEqual(self.browser.send("forget", view=FULL, all=True), OK)
        self.assertEqual(self.browser.send("verify", key=key, **PAGE), DENIED)
        self.assertEqual(self.observe(2, revision=rev), DENIED)
        self.assertEqual(self.search()["cards"], [])
        self.now += DAY
        self.assertEqual(self.observe(3), OK)
        self.assertEqual(self.search()["cards"][0]["at"], self.now)

    def test_open_is_one_shot_and_only_matching_final_page_is_located(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        for changes, landing in [({}, "located"), ({"title": "改稿"}, "changed"),
                                 ({"paragraphs": [PAGE["paragraphs"][0], "新内容"]}, "changed")]:
            key = self.open_first()
            self.assertEqual(self.browser.send("open", key=key, view=FULL), DENIED)
            result = self.browser.send("verify", key=key, **{**PAGE, **changes})
            self.assertEqual(result["landing"], landing)
            self.assertEqual(result.get("index"), 1 if landing == "located" else None)
            self.assertEqual(self.browser.send("verify", key=key, **PAGE), DENIED)
        duplicate = {**PAGE, "paragraphs": PAGE["paragraphs"] * 2}
        self.now += 1
        self.assertEqual(self.observe(2, duplicate), OK)
        key = self.open_first()
        self.assertEqual(self.browser.send("verify", key=key, **duplicate)["landing"], "unknown")

    def test_title_only_match_cannot_quote_or_highlight_the_first_paragraph(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        card = self.search(PAGE["title"])["cards"][0]
        self.assertTrue(card["titleOnly"])
        self.assertEqual(card["quote"], PAGE["title"])
        key = card["key"]
        self.assertEqual(self.browser.send("open", view=FULL, key=key)["url"], PAGE["url"])
        self.assertEqual(self.browser.send("verify", key=key, **PAGE), dict(ok=True, landing="unknown"))

    def test_popup_handoff_survives_release_but_wrong_target_and_reuse_fail(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        key = self.open_first(POPUP)
        self.assertEqual(self.browser.send("release", view=POPUP), OK)
        self.assertEqual(self.browser.send("verify", key=key, **PAGE)["landing"], "located")
        key = self.open_first()
        other = {**PAGE, "url": "https://alpha.test/articles/999"}
        self.assertEqual(self.browser.send("verify", key=key, **other), DENIED)
        self.assertEqual(self.browser.send("verify", key=key, **PAGE), DENIED)

    def test_new_query_timeouts_and_revocation_invalidate_old_results(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        key = self.search()["cards"][0]["key"]
        self.search("量子传感器")
        self.assertEqual(self.browser.send("open", view=FULL, key=key), DENIED)
        with patch("onceseen.service.time.monotonic", return_value=100):
            key = self.search()["cards"][0]["key"]
        with patch("onceseen.service.time.monotonic", return_value=221):
            self.assertEqual(self.browser.send("open", view=FULL, key=key), DENIED)
            key = self.open_first()
        with patch("onceseen.service.time.monotonic", return_value=237):
            self.assertEqual(self.browser.send("verify", key=key, **PAGE), DENIED)
        key = self.open_first()
        self.browser.send("status", removed={ALPHA: self.browser.proof.pop(ALPHA)})
        self.grant(epoch="e" * 32)
        self.assertEqual(self.browser.send("verify", key=key, **PAGE), DENIED)
        self.assertEqual(self.search()["cards"], [])

    def test_paused_verification_does_not_renew_expiry(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.assertEqual(self.browser.send("pause", view=FULL, paused=True), OK)
        self.now += 30 * DAY - 1
        self.assertEqual(self.observe(2), DENIED)
        key = self.open_first()
        self.assertEqual(self.browser.send("verify", key=key, **PAGE)["landing"], "located")
        key = self.open_first()
        self.now += 1
        self.assertEqual(self.browser.send("verify", key=key, **PAGE), DENIED)
        self.assertEqual(self.browser.send("pause", view=FULL, paused=False), OK)
        self.assertEqual(self.search()["cards"], [])

    def test_whole_week_pause_is_not_a_negative_search_even_after_restart(self):
        monday = NOW - DAY - DAY // 2
        self.now = monday - 9 * DAY
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.now = monday - 7 * DAY
        self.assertEqual(self.browser.send("pause", view=FULL, paused=True), OK)
        self.now += DAY
        self.assertEqual(self.observe(2), DENIED)
        self.assertEqual(self.browser.send("pause", view=FULL, paused=True), OK)
        self.restart()
        self.now = monday
        self.assertEqual(self.browser.send("pause", view=FULL, paused=False), OK)
        self.now = NOW
        self.assertEqual(self.observe(3), OK)
        self.restart()
        self.assertEqual(self.browser.send("rebuild", view=FULL), OK)
        result = self.search(period="week")
        self.assertEqual(result["cards"], [])
        self.assertTrue(result["uncovered"])
        self.assertEqual(result["pausedHosts"], [ALPHA])
        today = self.search(period="today")
        self.assertFalse(today.get("pausedHosts"))
        self.assertEqual(today["cards"][0]["at"], NOW)
        self.assertEqual(self.search("上周记忆")["cards"][0]["at"], NOW)
        self.assertFalse(self.search("上周记忆")["uncovered"])

    def test_pause_gap_is_scoped_and_cleared_with_its_grant(self):
        self.now -= 6 * DAY
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.now += DAY
        self.assertEqual(self.browser.send("pause", view=FULL, paused=True), OK)
        self.now += DAY
        self.grant(BETA, "d" * 32)
        self.now = NOW
        self.assertEqual(self.browser.send("pause", view=FULL, paused=False), OK)
        result = self.search(period="week")
        self.assertFalse(result["uncovered"])
        self.assertCountEqual(result["pausedHosts"], [ALPHA, BETA])
        self.assertEqual(result["cards"][0]["url"], PAGE["url"])
        popup = self.search(period="week", view=POPUP)
        self.assertEqual(popup["pausedHosts"], [ALPHA])
        self.assertNotIn(BETA, str(popup))
        beta = self.browser.send("search", query="记忆", view=FULL, restrictTo=BETA, period="week")
        self.assertTrue(beta["result"]["uncovered"])
        self.assertEqual(beta["result"]["pausedHosts"], [BETA])
        self.assertEqual(self.browser.send("forget", view=FULL, host=ALPHA), OK)
        self.restart()
        self.assertFalse(self.search(view=POPUP).get("pausedHosts"))
        self.assertEqual(self.search()["pausedHosts"], [BETA])
        self.browser.send("status", removed={BETA: self.browser.proof.pop(BETA)})
        self.grant(BETA, "e" * 32)
        self.assertFalse(self.search().get("pausedHosts"))

    def test_pauses_retain_no_article_data_and_follow_range_clear_and_expiry(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        for i in (1, 3):
            self.now = NOW + i * DAY
            self.assertEqual(self.browser.send("pause", view=FULL, paused=True), OK)
            self.now += 1000
            self.assertEqual(self.browser.send("pause", view=FULL, paused=False), OK)
        self.assertEqual(self.browser.send("forget", view=FULL, start=NOW, end=NOW + 2 * DAY), OK)
        self.restart()
        self.assertEqual(self.search()["pausedHosts"], [ALPHA])
        persisted = self.svc.db.execute("SELECT data FROM settings").fetchone()[0]
        self.assertNotIn(str(NOW + DAY), persisted)
        self.assertNotIn(PAGE["title"], persisted)
        self.now += 30 * DAY
        self.assertFalse(self.search().get("pausedHosts"))
        self.restart()
        self.assertNotIn(str(NOW + 3 * DAY), self.svc.db.execute("SELECT data FROM settings").fetchone()[0])

    def test_merged_pause_boundaries_cannot_hide_an_actual_visit_on_a_miss(self):
        self.now -= 10 * DAY
        self.pair()
        self.assertEqual(self.browser.send("pause", view=FULL, paused=True), OK)
        self.now += 5 * DAY
        self.assertEqual(self.browser.send("pause", view=FULL, paused=False), OK)
        self.assertEqual(self.observe(), OK)
        self.assertEqual(self.browser.send("pause", view=FULL, paused=True), OK)
        self.now = NOW
        self.assertEqual(self.browser.send("pause", view=FULL, paused=False), OK)
        self.assertEqual(len(self.search(period="week")["cards"]), 1)
        miss = self.search("量子传感器", period="week")
        self.assertFalse(miss["uncovered"])
        self.assertEqual(miss["pausedHosts"], [ALPHA])

    def test_overflow_is_unknown_only_for_affected_dates_and_does_not_cross_grants(self):
        self.now -= 6 * DAY
        self.pair()
        for _ in range(65):
            self.assertEqual(self.browser.send("pause", view=FULL, paused=True), OK)
            self.now += 1000
            self.assertEqual(self.browser.send("pause", view=FULL, paused=False), OK)
            self.now += 1000
        self.now = NOW
        self.grant(BETA, "d" * 32)
        self.restart()
        week = self.search(period="week")
        self.assertTrue(week["incompleteHistory"])
        self.assertFalse(week["uncovered"])
        self.assertEqual(week["pausedHosts"], [ALPHA])
        self.assertNotIn("unknownBefore", week)
        self.assertEqual(len(self.svc.state["grants"][ALPHA]["pauses"]), 64)
        self.assertNotIn("incompleteHistory", self.search(period="today"))
        beta = self.browser.send("search", query="记忆", view=FULL, restrictTo=BETA, period="week")
        self.assertNotIn("incompleteHistory", beta["result"])
        self.assertEqual(self.browser.send("forget", view=FULL, all=True), OK)
        self.restart()
        self.assertNotIn("incompleteHistory", self.search())
        self.assertNotIn("pausedHosts", self.search())

    def test_clear_during_pause_splits_history_without_resuming_collection(self):
        self.now -= 12 * DAY
        self.pair()
        self.assertEqual(self.browser.send("pause", view=FULL, paused=True), OK)
        self.now = NOW
        monday = NOW - DAY - DAY // 2
        self.assertEqual(self.browser.send("forget", view=FULL, start=monday - 7 * DAY, end=monday), OK)
        self.restart()
        self.assertEqual(self.observe(), DENIED)
        self.assertNotIn("pausedHosts", self.search(period="week"))
        self.assertEqual(self.search(period="today")["pausedHosts"], [ALPHA])
        self.assertEqual(self.browser.send("pause", view=FULL, paused=False), OK)
        self.assertEqual(self.observe(2), OK)
        self.assertNotIn("pausedHosts", self.search(period="week"))
        self.assertEqual(len(self.search(period="today")["cards"]), 1)

    def test_rebuild_after_a_long_idle_period_cannot_revive_expired_material(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.now += 30 * DAY
        self.assertEqual(self.browser.send("rebuild", view=FULL), OK)
        # Look before any search, so cleanup on search cannot make this pass.
        self.assertEqual(self.svc.memory.count(ALPHA), 0)
        self.now = NOW
        self.assertEqual(self.search()["cards"], [])

    def test_status_does_not_extend_view_or_opening_lifetime(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        session = self.svc.sessions[self.browser.connection]
        revision = self.browser.send("status")["revision"]
        with patch("onceseen.service.time.monotonic", return_value=100):
            response = self.browser.send("search", view=FULL, query="记忆", period="all")
            self.assertEqual(response["ttlMs"], 120_000)
            key = response["result"]["cards"][0]["key"]
        with patch("onceseen.service.time.monotonic", return_value=210):
            opening = self.open_first(POPUP)
        with patch("onceseen.service.time.monotonic", return_value=219.999):
            self.assertEqual(self.browser.send("status")["revision"], revision)
            self.assertIn(FULL, session.cards)
        with patch("onceseen.service.time.monotonic", return_value=220):
            self.assertEqual(self.browser.send("status")["revision"], revision)
            self.assertNotIn(FULL, session.cards)
            self.assertIn(POPUP, session.cards)
            self.assertIn(opening, session.openings)
            self.assertEqual(self.browser.send("open", view=FULL, key=key), DENIED)
        with patch("onceseen.service.time.monotonic", return_value=225):
            # An unrelated incoming frame purges all sessions, even if denied.
            self.assertEqual(self.svc.handle("browser:unknown", {}), DENIED)
            self.assertNotIn(opening, session.openings)
            self.assertEqual(self.browser.send("verify", key=opening, **PAGE), DENIED)
            empty = self.browser.send("search", view=FULL, query="量子传感器", period="all")
            self.assertEqual(empty["ttlMs"], 120_000)
            self.assertEqual(empty["result"]["cards"], [])

    def test_event_expiry_invalidates_unexpired_tickets_and_advances_revision_once(self):
        self.pair()
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(), OK)
        self.now += DAY
        self.assertEqual(self.observe(2, OTHER), OK)
        self.now = NOW + 30 * DAY - 1
        key = self.search()["cards"][0]["key"]
        opening = self.open_first(POPUP)
        previous = self.browser.send("status")["revision"]
        self.now += 1
        current = self.browser.send("status")["revision"]
        self.assertGreater(current, previous)
        session = self.svc.sessions[self.browser.connection]
        self.assertEqual(session.cards, {})
        self.assertEqual(session.openings, {})
        self.assertEqual(self.browser.send("open", view=FULL, key=key), DENIED)
        self.assertEqual(self.browser.send("verify", key=opening, **PAGE), DENIED)
        self.assertEqual(self.browser.send("status")["revision"], current)
        self.restart()
        self.now -= 1
        self.assertEqual(self.browser.send("status")["revision"], current)
        self.assertEqual(self.search()["cards"], [])
        self.assertEqual(self.search("灰鹭五八")["cards"][0]["url"], OTHER["url"])

    def test_expiry_lock_survives_a_failure_to_read_the_article_generation(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.now = NOW + 30 * DAY
        with patch.object(self.svc.memory, "_generation", side_effect=sqlite3.OperationalError("unavailable")):
            self.assertEqual(self.browser.send("status"), STORAGE)
        self.now = NOW + DAY
        self.restart()
        self.assertEqual(self.search()["cards"], [])

    def test_pruning_pauses_cannot_preempt_expiry_on_failed_access_write(self):
        self.pair()
        self.assertEqual(self.observe(), OK)
        self.assertEqual(self.browser.send("pause", view=FULL, paused=True), OK)
        self.now += 30 * DAY
        self.svc.db.execute("PRAGMA query_only=ON")
        self.assertEqual(self.browser.send("status"), STORAGE)
        self.svc.db.execute("PRAGMA query_only=OFF")
        self.now = NOW + DAY
        self.assertEqual(self.search()["cards"], [])
        self.restart()
        self.assertEqual(self.search()["cards"], [])

    def test_failed_expiry_is_retried_with_original_cutoff_after_clock_rollback(self):
        self.pair()
        self.grant(BETA, "d" * 32)
        self.assertEqual(self.observe(), OK)
        self.now += DAY
        self.assertEqual(self.observe(2, OTHER), OK)
        self.now = NOW + 30 * DAY - 1
        self.open_first()
        self.now += 1
        with patch.object(self.svc.memory, "forget", side_effect=sqlite3.OperationalError("full")):
            self.assertEqual(self.browser.send("status"), STORAGE)
            self.assertFalse(self.svc.sessions[self.browser.connection].openings)
        self.now = NOW + 2 * DAY
        self.restart()
        self.assertEqual(self.search()["cards"], [])
        self.assertEqual(self.search("灰鹭五八")["cards"][0]["url"], OTHER["url"])
