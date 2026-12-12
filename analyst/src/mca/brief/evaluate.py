"""The writer's evaluation harness: a fixed list of past days, a score per card, and a report.

Nothing here calls a model. Given drafts (from the writer once it runs, or
hand-written ones such as sample.py's), it renders and validates each one
against its day's pack and records, per card:

- validator: whether the brief passed, and the errors and warnings on the card;
- cause_fit: the verdict on a reported or timed cause (fits, too_late, unclear,
  unchecked, stale, after_close), or none;
- rejected spans by kind (pack_number, external_figure, date, time, magnitude, record, other);
- basis (reported, inferred, unexplained), cause_type, and whether the
  channel was sourced;

and, per brief: the result of the checks structured outputs leaves to code
(writer.check_stripped), sources whose URL never appeared in the research
step's search results, and unverified names: sentences with an instrument's
number and a capitalised word that is not a known name (a company outside the
lists, which code cannot pair with its number; a person reads these); sentences
beside a fact that deny or re-date it (undercuts, the reviewer's PROBES, which a
draft must not produce); and over-rejection: whether the brief was rejected by
the strict rules alone (fact_frame, elliptical, and the size and record words), so the cost
of those rules is counted every run. The report adds these up over the days.

The days are fixed so runs compare. Each is chosen for what it tests; most
come from the committed calibration baseline (calibration/baseline/), and the
last two are the daily-run rehearsals.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

from .attribution import split_sentences
from .render import CARD_FIELDS, DAY_FIELDS, FIELDS, render
from .schema import CAUSE_TYPES, draft_schema
from .validate import validate
from .writer import check_stripped

DAYS: list[tuple[str, str]] = [
    ("2024-08-05", "known shock day: a market-wide fall, many flags, causes widely reported"),
    ("2025-04-04", "known shock day: tariff selloff, the most flags in the baseline window but one"),
    ("2025-04-09", "unusual: a market-wide rally on a policy announcement during the session (cause timing)"),
    ("2024-11-06", "unusual: the day after an election, a cause public before the open"),
    ("2025-01-27", "unusual: a sector move on news over a weekend (overnight share)"),
    ("2026-06-26", "unusual: the day the stored SPY series was corrected"),
    ("2026-02-26", "busy, median for busy days: earnings-driven single-stock moves"),
    ("2026-04-24", "busy, median for busy days: a group of chip stocks moving together"),
    ("2025-11-12", "quiet with flags: causes may be small or unreported (unexplained is a valid answer)"),
    ("2023-12-20", "quiet with no flags: the brief should say it was quiet"),
    ("2026-11-24", "rehearsal day: earnings before the open, timing checked on stored bars"),
    ("2026-11-27", "rehearsal day: a half-day session after a holiday, no flags"),
]

VERDICTS = ("fits", "too_late", "unclear", "unchecked", "stale", "after_close")

# Sentences a draft must not produce: a sentence of the writer's own, beside a fact, that denies it or moves
# it to another day. The validator cannot judge meaning (the fact's words are code's, the sentence is the
# writer's), so the harness lists each one for a person; PROBES are the reviewer's cases, kept as a
# regression set the pattern must catch.
UNDERCUT = re.compile(
    r"^\W*(?:not\b|no\b|never\b|none\b|untrue|false\b|wrong\b|incorrect|(?:that|this|it)\s+(?:is|was|did|does|has|had)"
    r"(?:\s*n['’]t|\s+not|\s+never)\b|(?:earlier|later)\s+(?:in|that|this)\s+(?:the\s+)?(?:week|month|day)\b|"
    r"last\s+(?:week|month)\b|yesterday\b|the\s+(?:day|session)\s+before\b|"
    r"on\s+(?:monday|tuesday|wednesday|thursday|friday)\b)", re.IGNORECASE)
PROBES = ("Not true.", "Earlier in the week.", "That did not happen.", "It wasn't.", "No.", "Yesterday, in fact.",
          "None of that held.", "Later in the week.", "Wrong.")
# The rules made strict on purpose (F1, F2): a brief rejected by these alone may be a good brief turned away.
STRICT = {("fact_frame", None), ("elliptical", None), ("comma_splice", None), ("unsourced_report", None),
          ("typed_number", "magnitude"), ("typed_number", "record")}
# Warnings the strict rules give instead of an error (R1): counted, so the paid runs show the real rate.
STRICT_WARNINGS = ("sourced_claim", "record_claim", "no_verb")


def undercuts(segs: list[dict]) -> list[str]:
    """Sentences with no fact, next to a sentence with a fact, that start by denying or re-dating."""
    sents = split_sentences(segs)
    has = [any(k == "fact" for k, _ in x) for x in sents]
    out = []
    for i, x in enumerate(sents):
        if has[i] or not ((i and has[i - 1]) or (i + 1 < len(sents) and has[i + 1])):
            continue
        plain = "".join(v if k == "text" else v.get("text", "") for k, v in x).strip()
        if UNDERCUT.match(plain):
            out.append(plain)
    return out


def _strict(e: dict) -> bool:
    return (e["rule"], e.get("kind") if e["rule"] == "typed_number" else None) in STRICT


def score(draft: dict, pack: dict, search_urls: set[str] | None = None, instruments=None) -> dict:
    """One brief's scores. `search_urls`: every URL the research step's searches returned (None: not known).
    `instruments`: the stored instruments table, so company names typed by hand count as names."""
    r = render(draft, pack)
    v = validate(draft, pack, r, instruments=instruments)
    by_card: dict[str, dict] = {}
    for rc in r.cards:
        cid = rc["id"]
        pre = f"cards.{cid}."
        errs = [e for e in v["errors"] if str(e.get("where", "")).startswith(pre)]
        warns = [e for e in v["warnings"] if str(e.get("where", "")).startswith(pre)]
        by_card[cid] = {
            "check": rc.get("check"),
            "basis": rc.get("basis"),
            "cause_type": rc.get("cause_type"),
            "relation_to_day": rc.get("relation_to_day"),
            "channel_sourced": rc.get("channel_sourced"),
            "cause_fit": (rc.get("cause_fit") or {}).get("verdict"),
            "errors": Counter(e["rule"] for e in errs),
            "warnings": Counter(e["rule"] for e in warns),
            "rejected_spans": Counter(e["kind"] for e in errs if e["rule"] == "typed_number"),
        }
    texts = [r.fields[f] for f in FIELDS] + [r.day_cause[f] for f in DAY_FIELDS if r.day_cause] + \
        [rc[f] for rc in r.cards for f in CARD_FIELDS]
    undercut = [u for segs in texts for u in undercuts(segs)]
    strict = [e for e in v["errors"] if _strict(e)]
    sources = draft.get("sources") or []
    unseen = [s.get("url") for s in sources if search_urls is not None and s.get("url") not in search_urls]
    return {
        "date": pack["date"],
        "ok": v["ok"],
        "day_cause": {k: (r.day_cause or {}).get(k) for k in ("basis", "cause_type", "channel_sourced")},
        "render_problems": len(r.problems),
        "errors": Counter(e["rule"] for e in v["errors"]),
        "warnings": Counter(e["rule"] for e in v["warnings"]),
        "rejected_spans": v["rejected_spans"],
        "stripped_checks": check_stripped(draft, draft_schema(pack)),
        "sources": len(sources),
        "sources_not_in_search": unseen if search_urls is not None else None,
        "unverified_names": len(v["unverified_names"]),
        "unverified_name_words": v["unverified_names"],
        "undercuts": undercut,
        "strict_errors": len(strict),
        # F6. Rejected by the strict rules alone: the over-rejection to read, one brief at a time.
        "rejected_only_by_strict": bool(v["errors"]) and len(strict) == len(v["errors"]),
        "cards": by_card,
    }


def report(scores: list[dict], missing: list[str] = ()) -> dict:
    """Totals over the scored days. `missing`: fixed days with no draft (shown, never silently dropped)."""
    cards = [c for s in scores for c in s["cards"].values()]
    basis = Counter(c["basis"] for c in cards)
    types = Counter(c.get("cause_type") or "missing" for c in cards)
    rels = Counter(c.get("relation_to_day") or "missing" for c in cards)
    days = Counter((s["day_cause"] or {}).get("cause_type") or "missing" for s in scores)
    fit = Counter(c["cause_fit"] or "none" for c in cards)
    spans: Counter = Counter()
    for s in scores:
        spans.update(s["rejected_spans"])
    errors: Counter = Counter()
    warnings: Counter = Counter()
    for s in scores:
        errors.update(s["errors"])
        warnings.update(s["warnings"])
    return {
        "days_scored": len(scores), "days_missing": list(missing),
        "briefs_ok": sum(s["ok"] for s in scores),
        "cards": len(cards),
        "basis_mix": {b: basis.get(b, 0) for b in ("reported", "inferred", "unexplained")},
        "cause_type_mix": {k: types.get(k, 0) for k in (*CAUSE_TYPES, "missing") if types.get(k)},
        "channels_sourced": sum(bool(c.get("channel_sourced")) for c in cards),
        "relation_mix": dict(rels),
        "day_cause_mix": dict(days),
        "cause_fit": {k: fit.get(k, 0) for k in (*VERDICTS, "none")},
        "rejected_spans": dict(spans),
        "errors_by_rule": dict(errors), "warnings_by_rule": dict(warnings),
        "stripped_check_failures": sum(len(s["stripped_checks"]) for s in scores),
        "sources": sum(s["sources"] for s in scores),
        "sources_not_in_search": sum(len(s["sources_not_in_search"] or []) for s in scores),
        "unverified_names": sum(s["unverified_names"] for s in scores),
        "undercuts": sum(len(s["undercuts"]) for s in scores),
        "strict_errors": sum(s["strict_errors"] for s in scores),
        "over_rejected": [s["date"] for s in scores if s["rejected_only_by_strict"]],
        "days": scores,
    }


def render_report(rep: dict) -> str:
    n = rep["days_scored"]
    lines = [f"WRITER EVALUATION: {n} days scored, {rep['briefs_ok']} of {n} briefs passed the validator, "
             f"{rep['cards']} cards"]
    if rep["days_missing"]:
        lines.append(f"NOT SCORED (no draft): {', '.join(rep['days_missing'])}")
    lines += ["", "basis:     " + ", ".join(f"{k} {v}" for k, v in rep["basis_mix"].items()),
              "cause type: " + (", ".join(f"{k} {v}" for k, v in rep["cause_type_mix"].items()) or "none")
              + f"; channels sourced {rep['channels_sourced']}",
              "day's cause: " + (", ".join(f"{k} {v}" for k, v in rep["day_cause_mix"].items()) or "none")
              + "; cards vs the day: " + (", ".join(f"{k} {v}" for k, v in rep["relation_mix"].items()) or "none"),
              "cause fit: " + ", ".join(f"{k} {v}" for k, v in rep["cause_fit"].items() if v),
              "rejected spans: " + (", ".join(f"{k} {v}" for k, v in rep["rejected_spans"].items() if v) or "none"),
              f"schema checks left to code: {rep['stripped_check_failures']} failures",
              f"sources: {rep['sources']}, of which not in the search results: {rep['sources_not_in_search']}",
              f"sentences with a number and an unverified capitalised name: {rep['unverified_names']} (read these)",
              f"sentences beside a fact that deny or re-date it: {rep['undercuts']} (a draft must not produce these)",
              f"over-rejection: {len(rep['over_rejected'])} of {n} briefs rejected only by the strict rules "
              f"(fact_frame, elliptical, size words, record words; {rep['strict_errors']} errors; warned instead: "
              + ", ".join(f"{w} {rep['warnings_by_rule'].get(w, 0)}" for w in STRICT_WARNINGS) + ")"
              + (f": {', '.join(rep['over_rejected'])} (read these)" if rep["over_rejected"] else ""),
              "",
              f"{'date':<11} {'ok':<4} {'card':<26} {'basis':<12} {'cause fit':<12} {'rejected spans':<22} errors"]
    for s in rep["days"]:
        if not s["cards"]:
            lines.append(f"{s['date']:<11} {'yes' if s['ok'] else 'NO':<4} (no cards)")
        for cid, c in s["cards"].items():
            sp = ", ".join(f"{k} {v}" for k, v in c["rejected_spans"].items()) or "-"
            er = ", ".join(f"{k} {v}" for k, v in c["errors"].items()) or "-"
            lines.append(f"{s['date']:<11} {'yes' if s['ok'] else 'NO':<4} {cid[:26]:<26} {c['basis'] or '-':<12} "
                         f"{c['cause_fit'] or '-':<12} {sp:<22} {er}")
    return "\n".join(lines)


def run(drafts: dict[str, dict], packs: dict[str, dict], search_urls: dict[str, set[str]] | None = None,
        days: list[str] | None = None, instruments=None) -> dict:
    """Score the drafts for `days` (default: DAYS). A day without a draft or a pack is listed as missing."""
    want = days or [d for d, _ in DAYS]
    scores, missing = [], []
    for d in want:
        if d in drafts and d in packs:
            scores.append(score(drafts[d], packs[d], (search_urls or {}).get(d), instruments))
        else:
            missing.append(d)
    return report(scores, missing)


def to_json(rep: dict) -> str:
    return json.dumps(rep, indent=1, default=dict)


def write(rep: dict, out_dir: str | Path) -> Path:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / "writer-eval.json").write_text(to_json(rep) + "\n")
    path = out / "writer-eval.txt"
    path.write_text(render_report(rep) + "\n")
    return path
