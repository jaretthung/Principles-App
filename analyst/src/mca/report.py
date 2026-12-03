"""The Phase 1 output: a plain-text brief built only from the data pack.

No interpretation lives here. Every line is a number the engine measured,
so a reader can check the arithmetic before any AI writes on top of it.
"""

from __future__ import annotations

import math
from typing import Any

from . import display
from .pipeline import DailyResult
from .stats.types import CHECK_LABELS


def pct(x: Any, digits: int = 2, sign: bool = True) -> str:
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        return "n/a"
    return f"{x * 100:+.{digits}f}%" if sign else f"{x * 100:.{digits}f}%"


def num(x: Any, digits: int = 1) -> str:
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        return "n/a"
    return f"{x:.{digits}f}"


def rarity_phrase(d: dict) -> str:
    """How rare, as counted days: "as extreme on 3 of the past 2,520 days (about 1 in 840)"."""
    pctl = d.get("percentile")
    since = d.get("history_since") or (d.get("detail") or {}).get("history_since")
    z = d.get("z")
    bits = []
    n = d.get("n_history") or 0
    k = d.get("n_as_extreme")
    tail = f" (since {since[:4]})" if since else ""
    if n and k is not None:
        if k == 0:
            bits.append(f"the most extreme of the {n:,} days on record{tail}")
        else:
            bits.append(f"as extreme on {k:,} of the past {n:,} days (about 1 in {max(1, round(n / k)):,}){tail}")
    elif pctl is not None and n and pctl >= 1 - 0.5 / n:
        bits.append(f"the most extreme of {n:,} days{tail}")
    elif pctl is not None:
        # Rounded down, so a day that is not the record never reads as 100.0%.
        bits.append(f"bigger than {math.floor(pctl * 1000) / 10:.1f}% of days{tail}")
    if z is not None:
        bits.append(f"robust z {z:+.1f}")
    return ", ".join(bits)


def describe(d: dict, spans: int | None = None) -> str:
    """One line for a check result, in plain terms. `spans`: the card's, for a VIX change over more than one session
    (the same " over N sessions" as the brief's fact)."""
    c, s, det = d["check"], d["subject"], d.get("detail") or {}
    if c == "size":
        return f"{s} {'rose' if d['value'] > 0 else 'fell'} {pct(abs(d['value']), sign=False)}"
    if c == "volume":
        return f"{s} traded {num(det.get('ratio_to_20d'))}x its 20-day average volume"
    if c == "own_way":
        return (f"{s} moved {pct(det.get('actual'))} when its usual link to {det.get('driver')} "
                f"implied {pct(det.get('expected'))} (leftover {pct(det.get('residual'))})")
    if c == "broken_pair":
        return (f"{det.get('a')} {pct(det.get('return_a'))} and {det.get('b')} {pct(det.get('return_b'))}; "
                f"they usually move {det.get('usually')} (60-day correlation {num(det.get('rho_60d'), 2)})")
    if c == "under_surface":
        m = det.get("measure", s)
        if "share_up" in det:
            return (f"{pct(det['share_up'], 0, sign=False)} of stocks rose vs {pct(det.get('expected_share_up'), 0, sign=False)} "
                    f"expected for an S&P move of {pct(det.get('spy_return'))}")
        if "gap" in det:
            return f"{m}: {pct(det['gap'])} with the S&P at {pct(det.get('spy_return'))}"
        return f"{m}: {pct(det.get('spread'), sign=False)} ({det.get('best')} best, {det.get('worst')} worst)"
    if c == "fear_gauge":
        return (f"VIX {pct(det.get('vix_change_pct'), 1)} to {num(det.get('vix'))}{display.over_sessions(spans)} "
                f"when the S&P move of "
                f"{pct(det.get('spy_return'))} usually implies {pct(det.get('expected_change_pct'), 1)}")
    if c == "streak":
        if det.get("measure") == "run length":
            return f"{s} has moved {'up' if det.get('run', 0) > 0 else 'down'} {abs(det.get('run', 0))} days in a row"
        return f"{s.split(':')[0]} is {pct(det.get('distance'), 1)} from its 200-day average"
    if c == "data_surprise":
        return f"{det.get('name', s)}: actual {det.get('actual')} vs expected {det.get('expected')}"
    if c == "news_spike":
        return f"Coverage of '{s.split(':', 1)[1]}' at {pct(det.get('share_of_coverage'), 3, sign=False)} of world news"
    return s


def _table(rows: list[list[str]], header: list[str]) -> list[str]:
    widths = [max(len(str(x)) for x in col) for col in zip(header, *rows)] if rows else [len(h) for h in header]
    fmt = "  ".join("{:<" + str(w_) + "}" for w_ in widths)
    out = [fmt.format(*header), fmt.format(*["-" * w_ for w_ in widths])]
    out += [fmt.format(*[str(x) for x in r]) for r in rows]
    return out


def _outcome_rows(outcomes: dict) -> list[list[str]]:
    rows = []
    for h, o in outcomes.items():
        a, b = o["analogs"], o["ordinary"]
        rows.append([f"{h}d", str(a["n"]), pct(a["median"]), f"{pct(a['p10'])} to {pct(a['p90'])}",
                     pct(a["share_up"], 0, sign=False), pct(b["median"]), f"{pct(b['p10'])} to {pct(b['p90'])}",
                     pct(b["share_up"], 0, sign=False)])
    return rows


OUTCOME_HEADER = ["after", "n", "median", "10th to 90th", "up", "ordinary median", "ordinary 10th to 90th", "ordinary up"]


def _clock(v: str) -> str:
    return v if v == "overnight" else "by " + v[11:16] + " ET"


def timing_line(t: dict | None) -> str | None:
    """When the flagged move happened, in one line (stats/timing.py)."""
    if not t or not t.get("applicable"):
        return None
    if t.get("status") != "ok":
        return f"Timing: {t.get('status')}, {t.get('reason')}."
    sh, r = t["shares"], t["reached"]
    parts = ", ".join(f"{k.replace('_', ' ')} {v:.0%}" for k, v in sh.items())
    return (f"Timing of {t['measure']}: half done {_clock(r['p50'])} (a quarter {_clock(r['p25'])}, "
            f"three quarters {_clock(r['p75'])}); {parts}; path {t['path']['shape'].replace('_', ' ')}.")


def render(res: DailyResult) -> str:
    pack = res.data_pack()
    ch = pack["chance"]
    L: list[str] = []
    L.append(f"MARKET CLOSE ANALYST  {pack['date']}")
    L.append("=" * 72)
    L.append(chance_header(ch))
    if ch["verdict"] == "quiet":
        L.append("A quiet day is a valid result. Nothing below is more unusual than chance would produce.")
    L.append("")

    b = pack.get("benchmark") or {}
    if b.get("lines") or b.get("state") == "unchecked":
        L.append("BENCHMARK")
        L += [f"  {line}" for line in b.get("lines", [])]
        if b.get("note"):
            L.append(f"  {b['note']}")
        if b.get("lines"):
            L.append("  Scores use SPY as traded; a gap is reported, not corrected.")
        L.append("")

    L.append("THE DAY AT A GLANCE")
    L += _table([[g["ticker"], pct(g["return"]), num(g["z"]), pct(g["percentile"], 1, sign=False)] for g in pack["glance"]],
                ["ticker", "return", "robust z", "percentile"])
    m = pack["macro_glance"]
    if m:
        bits = []
        if "vix" in m:
            row = display.glance_row(pack, "VIX")
            bits.append(f"VIX {num(m['vix'])} ({m['vix_change']:+.1f}{display.over_sessions(row and row['spans'])})")
        for k, lab in (("y2", "2y"), ("y10", "10y"), ("y30", "30y")):
            if k in m:
                # as the brief's yield facts: " over N sessions" when the change covers more than one, and the day of
                # the value when it is not the report's own (the planner, 2026-12-03)
                on = m.get(k + "_as_of")
                stale = f" on {display.short_day(on)}" if on and str(on)[:10] != str(pack["date"])[:10] else ""
                over = display.over_sessions(display.raw_count(display.yield_count(pack, k)))
                bits.append(f"{lab} {m[k]:.2f}% ({m[k + '_change_bp']:+.0f} bp{over}{stale})")
        L.append("  " + " | ".join(bits))
    L.append("")

    if pack["sector_table"]:
        L.append("SECTORS")
        L += _table([[r["sector"], r["ticker"], pct(r["return"]), pct(r["vs_spy"]), num(r["z"])] for r in pack["sector_table"]],
                    ["sector", "fund", "return", "vs SPY", "robust z"])
        L.append("")
    if pack["index_drivers"]:
        L.append("INDEX DRIVERS (contribution = weight x return)")
        L += _table([[r["ticker"], r.get("sector") or "", pct(r["weight"], 2, sign=False), pct(r["return"]),
                      f"{r['contribution'] * 1e4:+.1f} bp"] for r in pack["index_drivers"]],
                    ["ticker", "sector", "weight", "return", "contribution"])
        L.append("")
    if pack["movers_by_rarity"]:
        L.append("S&P 500 MOVERS BY RARITY")
        L += _table([[r["ticker"], r.get("sector") or "", pct(r["return"]), num(r["z"]), pct(r["percentile"], 1, sign=False)]
                     for r in pack["movers_by_rarity"]], ["ticker", "sector", "return", "robust z", "percentile"])
        L.append("")

    L.append(f"ANOMALY CARDS (top {len(pack['cards'])} events, rarest first)")
    if not pack["cards"]:
        L.append("  None. Nothing passed both the z-score and the percentile test.")
    for i, c in enumerate(pack["cards"], 1):
        lead = c["lead"]
        L.append(f"{i}. [{c['label']}] {describe(lead, c.get('spans'))}")
        L.append(f"   {rarity_phrase(lead)}; chance on an ordinary day about 1 in {1 / max(lead['tail'], 1e-9):,.0f}")
        others = [s for s in c["members"] if s != lead["subject"]]
        if others:
            L.append(f"   Grouped with {len(others)} more ({c['grouped_because']}): {', '.join(others[:12])}"
                     + (" ..." if len(others) > 12 else ""))
        ctx = "Context, today's move rather than the flagged measure. "
        sp = c.get("split")
        if sp:
            L.append(f"   {ctx if sp.get('relation') == 'context' else ''}Split of {pct(sp['return'])}: market {pct(sp['market'])}, "
                     f"sector{' (' + sp['sector_fund'] + ')' if sp.get('sector_fund') else ''} {pct(sp['sector'])}, "
                     f"company {pct(sp['leftover'])}")
        st = c.get("similar_trigger")
        if st:
            L.append(f"   {ctx if st.get('relation') == 'context' else ''}Similar trigger: {st['rule']} ({len(st['dates'])} shown, most recent {st['dates'][-1]}). "
                     f"Returns of {c['subject'].split(':')[0]} afterwards:")
            L += ["     " + x for x in _table(_outcome_rows(st["outcomes"]), OUTCOME_HEADER)]
        tl = timing_line(c.get("timing"))
        if tl:
            L.append(f"   {tl}")
        L.append("")

    cm = pack["comovement"]
    if cm:
        L.append("WHAT MOVED TOGETHER (Associated: correlation is not cause)")
        for g in cm.get("packs_60d", [])[:6]:
            L.append(f"  Pack (60 days): {', '.join(g)}")
        for r in cm.get("changes_week", []):
            L.append(f"  {r['a']}/{r['b']} 60-day correlation {r['corr_before']:+.2f} -> {r['corr_now']:+.2f} this week")
        for r in cm.get("lead_lag_250d", [])[:5]:
            L.append(f"  {r['leader']} yesterday vs {r['follower']} today: correlation {r['corr']:+.2f} (n={r['n']})")
        L.append("")

    if pack["events_today"] or pack["reactions"]:
        L.append("EVENTS AND REACTIONS")
        for e in pack["events_today"]:
            L.append(f"  {e.get('time_et') or '':>5} {e.get('name') or e.get('event_key')}"
                     + (f": actual {e.get('actual')} vs expected {e.get('expected')}" if e.get("actual") is not None else ""))
        rx = pack["reactions"]
        if rx:
            L += ["  " + x for x in _table([[r["event_key"], r["date"], r["ticker"], pct(r["r_30m"]), pct(r["r_close"]),
                                              pct(r["r_next_day"])] for r in rx],
                                            ["event", "date", "ticker", "30 min", "close", "next day"])]
        L.append("")

    an = pack["analogs"]
    if an["days"]:
        L.append("HISTORICAL ANALOGS: SIMILAR CONDITIONS (15 closest days, 20+ trading days apart)")
        L.append("  " + ", ".join(f"{d['date'][:10]} ({d['distance']:.2f})" for d in an["days"]))
        if an["outcomes_spy"]:
            L.append("  SPY afterwards, beside every ordinary day:")
            L += ["    " + x for x in _table(_outcome_rows(an["outcomes_spy"]), OUTCOME_HEADER)]
        L.append("  Fifteen cases is a small sample; the range says more than the median.")
        L.append("")

    if pack["edges"]:
        hi = [e["ticker"] for e in pack["edges"] if e["edge"] == "52-week high"]
        lo = [e["ticker"] for e in pack["edges"] if e["edge"] == "52-week low"]
        L.append("AT THE EDGES")
        if hi:
            L.append(f"  52-week highs: {', '.join(hi)}")
        if lo:
            L.append(f"  52-week lows: {', '.join(lo)}")
        L.append("")

    if pack["events_next"]:
        L.append("SCHEDULED NEXT SESSION")
        for e in pack["events_next"]:
            L.append(f"  {str(e.get('date'))[:10]} {e.get('time_et') or '':>5} {e.get('name') or e.get('event_key')}")
        L.append("")

    if pack["data_quality"]:
        L.append("DATA QUALITY: HELD BACK FROM THE CHECKS UNTIL CONFIRMED")
        for q in pack["data_quality"]:
            L.append(f"  {q['ticker']} {pct(q['return'])}: {q['reason']}")
        L.append("")

    news = pack.get("news") or {}
    if news.get("note"):
        label = {"did_not_run": "NEWS CHECK DID NOT RUN: ", "partial": "NEWS CHECK PARTIAL: "}.get(news.get("check"),
                                                                                                  "NEWS CHECK: ")
        cite = news.get("citation") or {}
        L.append(label + news["note"] + (f" News coverage: {cite['text']} ({cite['url']})." if cite.get("url") else ""))
        L.append("")
    L += checks_run(ch)
    return "\n".join(L) + "\n"


def chance_header(ch: dict) -> str:
    """The report's first line under the title: the day's flags against chance (a pack's `chance`)."""
    return (f"{ch['flags']} flags today, {ch['expected']:.0f} expected by chance "
            f"({ch['tests']} tests). Verdict: {ch['verdict']}.")


def checks_run(ch: dict) -> list[str]:
    """The report's CHECKS RUN table: tests, flags and the number expected by chance, per check."""
    return ["CHECKS RUN"] + ["  " + x for x in _table(
        [[CHECK_LABELS.get(k, k), str(v["tests"]), str(v["flags"]), num(v["expected"])] for k, v in ch["by_check"].items()],
        ["check", "tests", "flags", "expected by chance"])]
