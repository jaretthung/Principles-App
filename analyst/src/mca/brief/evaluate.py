"""The writer's evaluation harness: a fixed list of past days, a score per card, and a report.

Nothing here calls a model. Given drafts (from the writer once it runs, or
hand-written ones such as sample.py's), it renders and validates each one
against its day's pack and records, per card:

- validator: whether the brief passed, and the errors and warnings on the card;
- cause_fit: the verdict on a reported or timed cause (fits, too_late, unclear,
  unchecked, stale, after_close), or none;
- rejected spans by kind (pack_number, external_figure, date, time, other);
- basis (reported, inferred, unexplained);

and, per brief: the result of the checks structured outputs leaves to code
(writer.check_stripped), sources whose URL never appeared in the research
step's search results, and unverified names: sentences with an instrument's
number and a capitalised word that is not a known name (a company outside the
lists, which code cannot pair with its number; a person reads these). The report adds these up over the days.

The days are fixed so runs compare. Each is chosen for what it tests; most
come from the committed calibration baseline (calibration/baseline/), and the
last two are the daily-run rehearsals.
"""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

from .render import render
from .schema import draft_schema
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
            "cause_fit": (rc.get("cause_fit") or {}).get("verdict"),
            "errors": Counter(e["rule"] for e in errs),
            "warnings": Counter(e["rule"] for e in warns),
            "rejected_spans": Counter(e["kind"] for e in errs if e["rule"] == "typed_number"),
        }
    sources = draft.get("sources") or []
    unseen = [s.get("url") for s in sources if search_urls is not None and s.get("url") not in search_urls]
    return {
        "date": pack["date"],
        "ok": v["ok"],
        "render_problems": len(r.problems),
        "errors": Counter(e["rule"] for e in v["errors"]),
        "warnings": Counter(e["rule"] for e in v["warnings"]),
        "rejected_spans": v["rejected_spans"],
        "stripped_checks": check_stripped(draft, draft_schema(pack)),
        "sources": len(sources),
        "sources_not_in_search": unseen if search_urls is not None else None,
        "unverified_names": len(v["unverified_names"]),
        "unverified_name_words": v["unverified_names"],
        "cards": by_card,
    }


def report(scores: list[dict], missing: list[str] = ()) -> dict:
    """Totals over the scored days. `missing`: fixed days with no draft (shown, never silently dropped)."""
    cards = [c for s in scores for c in s["cards"].values()]
    basis = Counter(c["basis"] for c in cards)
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
        "cause_fit": {k: fit.get(k, 0) for k in (*VERDICTS, "none")},
        "rejected_spans": dict(spans),
        "errors_by_rule": dict(errors), "warnings_by_rule": dict(warnings),
        "stripped_check_failures": sum(len(s["stripped_checks"]) for s in scores),
        "sources": sum(s["sources"] for s in scores),
        "sources_not_in_search": sum(len(s["sources_not_in_search"] or []) for s in scores),
        "unverified_names": sum(s["unverified_names"] for s in scores),
        "days": scores,
    }


def render_report(rep: dict) -> str:
    n = rep["days_scored"]
    lines = [f"WRITER EVALUATION: {n} days scored, {rep['briefs_ok']} of {n} briefs passed the validator, "
             f"{rep['cards']} cards"]
    if rep["days_missing"]:
        lines.append(f"NOT SCORED (no draft): {', '.join(rep['days_missing'])}")
    lines += ["", "basis:     " + ", ".join(f"{k} {v}" for k, v in rep["basis_mix"].items()),
              "cause fit: " + ", ".join(f"{k} {v}" for k, v in rep["cause_fit"].items() if v),
              "rejected spans: " + (", ".join(f"{k} {v}" for k, v in rep["rejected_spans"].items() if v) or "none"),
              f"schema checks left to code: {rep['stripped_check_failures']} failures",
              f"sources: {rep['sources']}, of which not in the search results: {rep['sources_not_in_search']}",
              f"sentences with a number and an unverified capitalised name: {rep['unverified_names']} (read these)",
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
