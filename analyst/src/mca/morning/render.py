"""morning-render/1 from a checked draft and the morning pack, or code's edition when there is no draft.

Code writes everything but the sentences: the sources' order and numbers (only cited sources, numbered from 1 in
order of first citation), their titles (the search result's), times and precision (fresh.py), background (a page
from before the cut, cited by a why alone), the labels, the agenda and the markets rows. Every edition is checked
against the contract (contract.check) before it may be stored; run.py stores code's edition in place of one that
fails.
"""

from __future__ import annotations

from urllib.parse import urlparse

from ..brief.render import segments
from ..brief.schema import READING_LABEL
from . import contract as C
from .draft import _REF, _SOURCE_REF, cites


def _base(mp: dict, written_by: str) -> dict:
    return {"version": C.VERSION, "date": mp["date"], "status": "ok", "written_at": mp["written_at"],
            "written_at_et": mp["written_at_et"], "cut": mp["cut"], "written_by": written_by,
            "trading_day": mp["trading_day"], "closed": mp["closed"], "day_brief_exists": mp["day_brief_exists"],
            "markets": mp["markets"], "agenda": mp["agenda"]}


def code_edition(mp: dict, reason: str) -> dict:
    """The edition code writes alone: no opener, stories, quick hits or sources; the reason in fallback.text."""
    r = {**_base(mp, "code"), "fallback": {"reason": reason, "text": C.REASONS[reason]}, "opener": None,
         "few_stories_note": None, "stories": [], "quick_hits": [], "sources": [], "removed": []}
    r["reading_minutes"] = C.reading_minutes(r)
    return r


def _renumber(text: str, new: dict[int, int]) -> str:
    def sub(m):
        s = _SOURCE_REF.match(m.group(1))
        return f"{{{{source:{new[int(s.group(1))]}}}}}" if s else m.group(0)
    return _REF.sub(sub, text)


def _title(info: dict, publisher: str) -> str:
    t = info.get("title")
    if isinstance(t, str) and t.strip():
        return " ".join(t.split())
    return publisher or urlparse(info.get("url") or "").netloc


def model_edition(mp: dict, draft: dict, info: dict[int, dict], removed: list[dict]) -> dict:
    """The edition from a checked draft (draft.validate passed or its problems were removed, and the independent
    check's removals applied). `info`: draft.sources_info."""
    order: list[int] = []
    stories = draft.get("stories") or []
    texts = [*(draft.get("opener") or []),
             *[t for s in stories for f in ("what_happened", "why") for t in s.get(f) or []],
             *(draft.get("quick_hits") or [])]
    for t in texts:
        for n in cites(t):
            if n not in order:
                order.append(n)
    new = {old: i for i, old in enumerate(order, 1)}
    by_n = {s["n"]: s for s in draft.get("sources") or [] if isinstance(s, dict)}
    why_only = {n for s in stories for t in s.get("why") or [] for n in cites(t)} - {
        n for t in [*(draft.get("opener") or []), *(draft.get("quick_hits") or []),
                    *[t for s in stories for t in s.get("what_happened") or []]] for n in cites(t)}
    sources = []
    for old in order:
        s, i = by_n[old], info[old]
        sources.append({"n": new[old], "publisher": " ".join(s["publisher"].split()), "title": _title(i, s["publisher"]),
                        "published_at": i["published_at"], "precision": i["precision"], "url": i["url"],
                        "gist": " ".join(s["gist"].split()) if s["gist"] else None,
                        # with no time (an old copy of a page dated later) it is undated, not background
                        "background": i["status"] == "before" and i["precision"] is not None and old in why_only})
    problems: list[dict] = []

    def paras(ts: list[str], where: str) -> list[list[dict]]:
        if not ts:
            return []
        return [segments(" ".join(_renumber(t, new) for t in ts), {}, sources, where, problems)]

    row_names = {r["id"]: r.get("name") for r in mp["markets"]["rows"]}
    lib = {p["id"]: p for p in mp["principles"]}
    items = {i["key"]: i for i in mp["agenda"]["items"]}
    out_stories = []
    for k, s in enumerate(stories, 1):
        w = f"stories.s{k}"
        reported = s["why_state"] == "reported" and bool(s.get("why"))
        st = {"key": f"s{k}", "tag": {"key": s["tag"], "label": C.TAGS[s["tag"]]}, "headline": " ".join(s["headline"].split()),
              "what_happened": paras(s["what_happened"], f"{w}.what_happened"),
              "why_state": "reported" if reported else "unexplained",
              "why": paras(s["why"], f"{w}.why") if reported else None,
              "unexplained_text": None if reported else C.UNEXPLAINED_TEXT,
              "reading": ({"label": READING_LABEL, "paragraphs": paras(s["reading"], f"{w}.reading")}
                          if s.get("reading") else None),
              "chain": {"cause_type": {"key": s["cause_type"], "label": C.CAUSE_LABELS[s["cause_type"]]},
                        "via": [{"key": v, "label": C.VIA_LABELS[v]} for v in dict.fromkeys(s.get("via") or [])],
                        "channel": paras([s["channel"]], f"{w}.chain.channel"),
                        "moved": [{"key": m, "label": row_names[m]} for m in dict.fromkeys(s.get("moved") or [])]},
              "principles": [dict(lib[p]) for p in dict.fromkeys(s.get("principle_ids") or [])]}
        if s.get("watch"):
            it = items[s["watch"]]
            st["watch"] = {"key": it["key"], "label": it["name"], "time_et": it["time_et"]}
        out_stories.append(st)
    hits = []
    for j, t in enumerate(draft.get("quick_hits") or []):
        n = new[cites(t)[0]]
        hits.append({"paragraphs": paras([t], f"quick_hits[{j}]"),
                     "undated": sources[n - 1]["precision"] not in C.TIMED})
    r = {**_base(mp, "model"), "fallback": None,
         "opener": paras(draft.get("opener") or [], "opener") or None,
         "few_stories_note": C.few_stories(len(out_stories)), "stories": out_stories, "quick_hits": hits,
         "sources": sources, "removed": list(removed)}
    r["reading_minutes"] = C.reading_minutes(r)
    if problems:
        r["_segment_problems"] = problems   # run.py refuses an edition with these, as check() would
    return r
