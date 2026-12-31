"""Known gaps for the current grant. Never infer coverage from search hits."""

from .memory import _RETENTION_MS

_LIMIT = 64


def validate(grant, paused):
    # Existing v2 grants may have no pause history, even when currently paused.
    intervals = grant.get("pauses", [])
    if not isinstance(intervals, list) or len(intervals) > _LIMIT:
        raise ValueError("invalid pause history")
    last = -1
    for pair in intervals:
        if (not isinstance(pair, list) or len(pair) != 2 or
                any(type(t) is not int for t in pair) or not last < pair[0] < pair[1]):
            raise ValueError("invalid pause interval")
        last = pair[1]
    for field in ("pausedAt", "unknownBefore"):
        if field in grant and (type(grant[field]) is not int or grant[field] < 0):
            raise ValueError("invalid boundary")
    if not paused and "pausedAt" in grant:
        raise ValueError("unexpected active pause")


def _updated(grant, intervals):
    merged = []
    for start, end in sorted(intervals):
        if start >= end:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    if len(merged) > _LIMIT:
        # Bound the settings row without turning missing history into a full-week pause.
        grant["unknownBefore"] = max(grant.get("unknownBefore", 0), merged[-_LIMIT - 1][1])
    if merged:
        grant["pauses"] = merged[-_LIMIT:]
    else:
        grant.pop("pauses", None)
    return grant


def toggle(grant, paused, now):
    result = grant.copy()
    if paused:
        result["pausedAt"] = now
        return result
    start = result.pop("pausedAt", None)
    if start is None or start > now:
        # An old client or a clock reversal cannot establish the start.
        result["unknownBefore"] = max(now, result.get("unknownBefore", 0))
        return result
    return _updated(result, [*grant.get("pauses", []), [start, now]])


def clear(grant, scope, now):
    """Remove cleared intervals, keeping the user's current pause switch intact."""
    result = grant.copy()
    if "host" in scope:
        result.pop("pauses", None)
        result.pop("unknownBefore", None)
        if "pausedAt" in result:
            result["pausedAt"] = now
        return result
    start, end = scope.get("start", 0), scope["end"]
    if start < result.get("unknownBefore", 0) <= end:
        # The boundary summarizes all earlier gaps, not just the last one.
        # Clip it to the start of the wipe, never to a discarded pause time.
        if start > max(grant["since"], now - _RETENTION_MS):
            result["unknownBefore"] = start
        else:
            result.pop("unknownBefore")
    spans = []
    for lo, hi in grant.get("pauses", []):
        spans.extend(([lo, min(hi, start)], [max(lo, end), hi]))
    if "pausedAt" in grant and grant["pausedAt"] < end and start < now:
        spans.append([grant["pausedAt"], start])
        result["pausedAt"] = min(end, now)
    return _updated(result, spans)


def prune(grant, now):
    cutoff = now - _RETENTION_MS
    spans = grant.get("pauses", [])
    first_boundary = (spans[0][0] or spans[0][1]) if spans else None
    if all(t is None or t == 0 or t > cutoff
           for t in (first_boundary, grant.get("pausedAt"), grant.get("unknownBefore"))):
        return grant
    result = grant.copy()
    if result.get("unknownBefore", 0) <= cutoff:
        result.pop("unknownBefore", None)
    # Zero means "already paused at the retention boundary". Do not rewrite
    # the database on every status poll as that boundary moves.
    if "pausedAt" in result and result["pausedAt"] <= cutoff:
        result["pausedAt"] = 0
    return _updated(result, [[lo if lo > cutoff else 0, hi] for lo, hi in spans if hi > cutoff])


def describe(result, grants, now):
    """Return only facts about the selected hosts, never the pause timeline."""
    start = result["start"] if result["start"] is not None else now - _RETENTION_MS
    end = min(result["end"] or now, now)
    paused_hosts = []
    unavailable = 0
    for host, grant in grants.items():
        since = grant["since"]
        if result["end"] is not None and since >= result["end"]:
            unavailable += 1
            continue
        lo = max(start, since)
        spans = grant.get("pauses", [])
        if "pausedAt" in grant:
            spans = [*spans, [grant["pausedAt"], now]]
        if lo < grant.get("unknownBefore", 0):
            result["incompleteHistory"] = True
        if lo < end and any(left < end and lo < right for left, right in spans):
            paused_hosts.append(host)
            if any(left <= lo and right >= end for left, right in spans):
                unavailable += 1
    if paused_hosts:
        result["pausedHosts"] = paused_hosts
    result["uncovered"] = (result["period"] in ("today", "week") and not result["cards"]
                           and unavailable == len(grants))
