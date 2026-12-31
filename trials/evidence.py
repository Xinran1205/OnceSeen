"""The shared synchronous onceseen-evidence/1 rule. No platform or local-store dependency."""

import json
import math
import re
import unicodedata


AGENT = "onceseen-evidence"
VERSION = "1"
_ID = re.compile("[0-9a-f]{32}")
_CLUE = "长期记忆"
# Extra guard for the narrow synthetic corpus. The local binder must separately
# prove that every excerpt belongs to this run's authorized observations.
_ADDRESS = re.compile(r"[/\\:@#]|[a-z0-9]\.[a-z0-9]|\d{6}|[a-f0-9]{32}", re.I)


def dumps(obj):
    return json.dumps(obj, allow_nan=False, ensure_ascii=False, separators=(",", ":"))


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate field")
    return result


def strict_loads(text):
    """Fail closed on duplicate members, invalid Unicode and non-finite numbers."""
    if type(text) is not str:
        raise ValueError("expected JSON string")
    try:
        obj = json.loads(text, object_pairs_hook=_unique)
        pending = [obj]
        while pending:
            value = pending.pop()
            if isinstance(value, dict):
                pending.extend(value.keys())
                pending.extend(value.values())
            elif isinstance(value, list):
                pending.extend(value)
            elif isinstance(value, str):
                if "\0" in value:
                    raise ValueError
                value.encode("utf-8", "strict")
            elif isinstance(value, float) and not math.isfinite(value):
                raise ValueError
        return obj
    except (RecursionError, ValueError):
        raise ValueError("invalid JSON") from None


def _fields(obj, *names):
    if type(obj) is not dict or obj.keys() != set(names):
        raise ValueError("unexpected fields")


def _identifier(key):
    if type(key) is not str or not _ID.fullmatch(key):
        raise ValueError("invalid temporary key")
    return key


def validate(text):
    """Check the wire before dispatch and again at the function boundary."""
    if type(text) is not str or len(text) > 65536 or len(text.encode("utf-16-le")) > 2 * 65536:
        raise ValueError("invalid wire size")
    obj = strict_loads(text)
    _fields(obj, "request", "clues", "time", "evidence")
    keys = {_identifier(obj["request"])}
    time = obj["time"]
    _fields(time, "range", "mode")
    if obj["clues"] != [_CLUE] or time["range"] != "previous_week" or time["mode"] not in ("prefer", "require"):
        raise ValueError("unsupported trial")
    items = obj["evidence"]
    if type(items) is not list or not 1 <= len(items) <= 3:
        raise ValueError("invalid batch size")
    for item in items:
        _fields(item, "key", "event", "within", "quote")
        key = _identifier(item["key"])
        if key in keys or item["event"] != "foreground" or type(item["within"]) is not bool:
            raise ValueError("invalid observation")
        keys.add(key)
        quote = item["quote"]
        if (type(quote) is not str or not 1 <= len(quote) <= 300 or not quote.strip()
                or not quote.isprintable() or _ADDRESS.search(unicodedata.normalize("NFKC", quote))):
            raise ValueError("invalid excerpt")
    return obj


def evaluate(text):
    """Return a report only for positive evidence or an explicit group exclusion."""
    try:
        doc = validate(text)
    except ValueError:
        return {"state": "failed", "error": "REJECTED"}
    checks = []
    for item in doc["evidence"]:
        if doc["time"]["mode"] == "require" and not item["within"]:
            reason = "outside_required_time"
        elif _CLUE not in item["quote"]:
            reason = "no_literal_match"
        else:
            reason = "text_and_time" if item["within"] else "text_only"
        checks.append({"key": item["key"], "reason": reason})

    reasons = {item["reason"] for item in checks}
    if "text_and_time" in reasons:
        decision = "possible_match"
    elif reasons == {"outside_required_time"}:
        decision = "excluded"
    else:
        return {"state": "unconfirmed", "rawReturn": "INSUFFICIENT"}
    body = dumps({"request": doc["request"], "decision": decision, "checks": checks, "suggest_search": False})
    return {"state": "succeeded", "body": body, "sources": [c["key"] for c in checks]}


def distort(report, fault):
    """Trial-only faults selected by the harness, never by the submitted payload."""
    if fault in (None, ""):
        return report
    if fault == "exception":
        raise RuntimeError("injected function failure")
    if fault == "unknown_raw":
        return {"state": "unconfirmed", "rawReturn": "UNKNOWN"}
    if fault == "overflow":
        return {**report, "body": report["body"].ljust(65537)}
    if fault not in ("sources", "both", "reasons"):
        raise ValueError("unknown fault")
    body = strict_loads(report["body"])
    checks = body["checks"]
    sources = report["sources"].copy()
    if len(checks) < 2 or checks[0]["reason"] == checks[1]["reason"]:
        raise ValueError("expected two distinguishable claims")
    if fault in ("sources", "both"):
        sources[0], sources[1] = sources[1], sources[0]
    if fault in ("both", "reasons"):
        field = "key" if fault == "both" else "reason"
        checks[0][field], checks[1][field] = checks[1][field], checks[0][field]
    return {**report, "body": dumps(body), "sources": sources}
