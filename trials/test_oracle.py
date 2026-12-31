"""An agreeing pair of reports can still cite the wrong event."""
import copy
import json
import unittest

from oracle import Case, check, fixed, open_batch


class OracleTests(unittest.TestCase):
    def setUp(self):
        self.batch = open_batch(fixed("Q01", "prefer"))
        self.keys = list(self.batch.mapping)
        self.body = dict(request=self.batch.request, decision="possible_match", suggest_search=False,
                         checks=[dict(key=k, reason=r) for k, r in zip(self.keys, ("text_and_time", "text_only"))])

    def verdict(self, body, keys):
        return check(self.batch, dict(state="succeeded", body=json.dumps(body), sources=keys))

    def test_both_routes_can_agree_and_still_be_wrong(self):
        self.assertEqual(self.verdict(self.body, self.keys), "possible_match")
        for fault in ("sources", "both", "reasons"):
            body = copy.deepcopy(self.body)
            keys = self.keys if fault == "reasons" else self.keys[::-1]
            if fault == "both":
                for item, key in zip(body["checks"], keys):
                    item["key"] = key
            if fault == "reasons":
                for item, reason in zip(body["checks"], ("text_only", "text_and_time")):
                    item["reason"] = reason
            direct = (body, keys)
            platform = copy.deepcopy(direct)
            self.assertEqual(direct, platform)
            for result in (direct, platform):
                self.assertEqual(self.verdict(*result), "rejected", fault)

    def test_mismatched_record_or_unknown_report_is_never_displayed(self):
        for key, value in [("request", "bad"), ("checks", self.body["checks"][:1]),
                           ("suggest_search", 0), ("extra", "x"), ("decision", "excluded")]:
            self.assertEqual(self.verdict({**self.body, key: value}, self.keys), "rejected")
        for key in ("within", "event", "version", "paragraph", "at", "url", "quote", "title"):
            case = fixed("Q01", "prefer")
            case.cards[0][key] = "bad"
            with self.assertRaises(ValueError):
                open_batch(case)
        for state in ("novel", None, "succeeded"):
            self.assertEqual(check(self.batch, {"state":state}), "pending")
        self.assertEqual(check(self.batch, {"state":"unconfirmed","rawReturn":"UNKNOWN"}), "pending")

    def test_frozen_cases_have_no_room_for_a_hidden_source(self):
        case = fixed("Q01","prefer")
        for cards in (case.cards[:1], case.cards[::-1], case.cards * 2):
            with self.assertRaises(ValueError):
                open_batch(Case(case.name, case.mode, cards, case.landing))
        self.assertIsNone(open_batch(fixed("Q00", "require")))
        for name, first in [("Q01","v1"),("Q17","v4"),("Q17b","v1")]:
            batch = open_batch(fixed(name,"prefer"))
            self.assertEqual(next(iter(batch.mapping.values()))["event"],first)
            self.assertNotEqual(batch.request,self.batch.request)
            self.assertFalse(set(batch.mapping).intersection(self.keys))
            payload = json.loads(batch.text)
            self.assertEqual([row["within"] for row in payload["evidence"]].count(True),1)
            for denied in (".test", "https", "给助手", name, "v1", "A1", "p2", "hidden"):
                self.assertNotIn(denied,batch.text)
            self.assertEqual(set(payload), {"request", "time", "clues", "evidence"})
            for key, item in zip(batch.mapping, payload["evidence"], strict=True):
                self.assertEqual(item, dict(key=key, event="foreground", within=batch.mapping[key]["within"],
                                            quote="图二把长期记忆分为三类。"))
            batch.mapping[key]["at"] += 1
            with self.assertRaises(ValueError):
                batch.verify()
