"""The industries & commodities board (schema/library_and_sectors.md, B.2 and C.2): returns, measured
co-movement and signal ratios for every sector, industry and commodity fund. No model; nothing here is scored.

It reads the panel with the industry funds (store.load_panel(industry=True)); the pack never does. Each figure is
from stored adjusted closes and FRED's 10-year yield as of the board's day only. A null always comes with a reason
or `too_few`; nothing is filled.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from .panel import Panel
from .stats import robust
from .stats.quality import HELD_PREFIXES, SPLIT_RATIOS, SUSPECT_MOVE
from .universe import COMMODITIES, INDUSTRY_FUNDS, SECTOR_FUNDS, UNIVERSE

VERSION = "industries/4"     # /2 adds score, se, typical_move, per_typical, closes_60, drivers_today, ratio levels and text;
                             # /3 adds beta_within_2se to each sensitivity; /4 adds driver_moves, typical_text,
                             # closes_60_text, score_text and each fund's closes_60_gaps
# What industries/4 added, board level (also in `units`) and per fund.
V4_BOARD = {"driver_moves", "typical_text", "closes_60_text", "score_text"}
V4_FUND = {"closes_60_gaps"}
# Added to each driver_moves entry within industries/4, without a version bump (the planner's rule, 2026-12-03: an
# additive, optional field whose absence only removes an affordance needs none). strip_id: the id of the day's glance
# strip row the driver is read from (DRIVER_GLANCE), so the page links the two from a stored id. An older /4 board
# lacks it, and the page then shows no link. spans (with spans_reason and spans_caveat when it is over 1): as the day's
# glance row has them, beside the "N× typical" (the planner, 2026-12-03); absent on a board read from a strip stored
# before spans (not recorded, never 1).
V4_OPTIONAL_DRIVER_MOVE = {"strip_id", "spans", "spans_reason", "spans_caveat"}
# The units text industries/2 and /3 rows carry for the two keys whose meaning /4 changed (per_typical's size is
# the board's typical move from /4 on): stored rows keep theirs, and the /3 fixture is written with these.
UNITS_V3 = {"typical_move": "median absolute daily change of the driver on the fitted days, in the driver's unit",
            "per_typical": ("% per typical daily move of that driver alone; drivers move together, so these do not "
                            "add up across drivers")}
LABEL = "measured co-movement, not cause"
REFERENCE = "SPY"
HORIZONS = {"d1": 1, "d5": 5, "d20": 20}
WINDOWS = {"w60": (60, 40), "w250": (250, 150)}        # sessions, minimum n (planner's decision 2)
RATIO_YEAR, RATIO_MIN_N = 250, 200
DRIVERS = ("y10", "oil", "dollar", "credit")
CLOSES_N = 60                 # each fund's last closes, for its line (sessions_60)
R2_NEGLIGIBLE = 0.02          # a display threshold for the page, not a test
READ_AS_NOTE = "Common market readings, not something this board measures or tests."
# Authored text (the planner's, 2026-12-02): how each ratio is commonly read, and what else moves it. Shown beside the
# ratio's numbers; never joined to one as if it were measured.
RATIO_TEXT = {
    "CPER/GLD": (
        ("Commonly read as a gauge of growth expectations: copper is bought mostly for industry and "
         "building, gold mostly as a store of value, so a rising ratio is often read as markets "
         "leaning toward stronger growth."),
        ("Gold also moves with interest rates after inflation, the dollar and central-bank buying, and"
         " copper with Chinese demand and mine supply, so the ratio can fall because gold is strong "
         "without any change in the growth outlook.")),
    "XLY/XLP": (
        ("Commonly read as a gauge of confidence in consumer spending: purchases people can postpone "
         "rise and fall with the economy more than everyday staples do, so a rising ratio is often "
         "read as more confidence."),
        ("The discretionary fund is dominated by a few very large companies, so their own news can "
         "move the ratio; staples also tend to trade a little like bonds, so the ratio can rise simply"
         " because interest rates rose.")),
    "HYG/IEF": (
        ("Commonly read as a gauge of appetite for credit risk: high-yield bonds can default and "
         "Treasuries are not expected to, so a rising ratio is often read as investors being more "
         "willing to lend to weaker companies."),
        ("Both funds fall when Treasury yields rise, but the Treasury fund falls more, so the ratio "
         "also rises on a plain rise in yields with no change in credit risk. The high-yield spread is"
         " the cleaner measure of credit risk on its own.")),
    "SMH/SPY": (
        ("Commonly read as a gauge of whether chipmakers are leading the market: a rising ratio means "
         "semiconductor stocks are outpacing the broad index, often read as confidence in technology "
         "investment."),
        ("The chip fund is concentrated in a few very large companies, and those companies are also a "
         "large part of the broad index, so one firm's results can move the ratio and the ratio "
         "understates how much chips are driving the index itself.")),
    "KRE/SPY": (
        ("Commonly read as a gauge of how markets view smaller lenders, which depend on local loans "
         "and deposits: a rising ratio means regional banks are outpacing the broad index, often read "
         "as confidence in lending conditions."),
        ("Regional banks earn the gap between what they pay on deposits and what they charge on loans,"
         " so the ratio also moves with the gap between short and long interest rates, and with "
         "worries about commercial property loans.")),
    "IWM/SPY": (
        ("Commonly read as a gauge of appetite for smaller companies, which earn more of their money "
         "inside the US: a rising ratio means small caps are outpacing the broad index, often read as "
         "confidence in the domestic economy."),
        ("Smaller companies carry more debt whose interest cost resets with rates, so the ratio is "
         "sensitive to interest rates; and the broad index is dominated by a few very large companies,"
         " so the ratio can fall just because those few are rising.")),
}
RATIOS = [
    ("CPER", "GLD", "Copper over gold"),
    ("XLY", "XLP", "Consumer discretionary over consumer staples"),
    ("HYG", "IEF", "High-yield bonds over Treasuries"),
    ("SMH", "SPY", "Semiconductors over the S&P 500"),
    ("KRE", "SPY", "Regional banks over the S&P 500"),
    ("IWM", "SPY", "Small caps over the S&P 500"),
]
UNITS = {"ret": "%", "rel_spy": "pp", "y10": "% per +10 bp", "oil": "% per +1%", "dollar": "% per +1%",
         "credit": "% per +1 pp of HYG minus IEF", "level": "as of this snapshot", "chg_20d": "%",
         "pctile_1y": "0-100",
         "score": ("robust z and percentile of the size of the change over that many sessions, as on the glance strip: "
                   "z is the change minus the median over 1.4826 × the median absolute deviation of the prior 252 "
                   "values; percentile is the share of up to the prior 2520 changes that were closer to their median "
                   "than this one, either direction. d5 and d20 changes overlap (neighbouring values share days), so "
                   "their history holds fewer independent values than its count"),
         "se": "HC1 standard error of beta; assumes independent days",
         "typical_move": ("median absolute daily change of the driver on this cell's fitted days (the days with both "
                          "the fund's and the driver's change), in the driver's unit; not the size per_typical is for"),
         "per_typical": ("% for a rise of the board's typical daily move of that driver over the window "
                         "(driver_moves.<driver>.typical.<window>), from that driver alone, computed before rounding; "
                         "not beta times typical_move, which is for the cell's own fitted days and can differ where "
                         "the fund has fewer days than the driver; drivers move together, so these do not add up "
                         "across drivers"),
         "drivers_today": ("each driver's latest published daily change, in the unit its beta uses; `stale` means it "
                           "is from an earlier day than the board; `spans`, `spans_reason` and `spans_caveat` as "
                           "the day's glance row has them (no `spans` on a day stored before it: not recorded)"),
         "closes_60": "the fund's close on each of sessions_60 (null where none)",
         "driver_moves": ("each driver's latest daily change and its typical daily move per window, in the reader's "
                          "unit (`unit`), as the glance strip states the change"),
         "levels_1y": "the ratio's level on each of sessions_250 (null where an input has no close)",
         "beta_within_2se": ("true when beta is within two HC1 standard errors of zero (|beta| < 2 se, from the "
                             "unrounded values): this driver alone shows no detectable linear relation with the fund "
                             "over the window, and the page draws the sensitivity in grey. Assumes independent days; "
                             "with this many cells some will look real by chance, so it is a reading aid, not a test "
                             "result. Null when beta is"),
         "r2_negligible_below": ("below this share of the variation in the fund's daily moves explained by this "
                                 "driver, the page draws the sensitivity in grey; a display threshold, not a test. "
                                 "For industries/2 boards only: from industries/3 the page greys on beta_within_2se")}


def funds() -> list[dict]:
    """The board's rows, in display order: sector funds (the 11 SPDRs, then SOXX, SMH, IGV), industry, commodity."""
    sector = [*SECTOR_FUNDS.values(), *[i for i in UNIVERSE if i.asset_class == "sector"
                                        and i not in SECTOR_FUNDS.values()]]
    return ([{"inst": i, "group": "sector"} for i in sector]
            + [{"inst": i, "group": "industry"} for i in INDUSTRY_FUNDS]
            + [{"inst": i, "group": "commodity"} for i in COMMODITIES])


def _r(x, nd=2):
    return None if x is None or not np.isfinite(x) else round(float(x), nd)


def _r0(x, nd):
    """_r for the driver view's fields, with no negative zero (a change that rounds to 0 reads 0)."""
    v = _r(x, nd)
    return None if v is None else v + 0.0


def _ret(c: pd.Series, i: int, k: int) -> float | None:
    """% change over the k sessions ending at position i; None if either close is missing."""
    if i - k < 0:
        return None
    a, b = c.iloc[i - k], c.iloc[i]
    return (b / a - 1) * 100 if np.isfinite(a) and np.isfinite(b) and a else None


def _ytd(c: pd.Series, day: pd.Timestamp) -> float | None:
    """% change from the last close of the prior year; None for a fund with no close in that year."""
    prior = c[c.index.year < day.year].dropna()
    if prior.empty or not np.isfinite(c.at[day]):
        return None
    return (c.at[day] / prior.iloc[-1] - 1) * 100


def _scored(changes: pd.Series, at: pd.Timestamp) -> dict:
    """The pack's yardstick on a change, as display.glance scores one: robust z and the percentile of its size."""
    sc = robust.score(changes.dropna(), at)
    return {"z": _r(sc.z, 3) if sc else None, "percentile": _r(sc.percentile, 4) if sc else None,
            **robust.counts(sc)}


def scores(c: pd.Series, day: pd.Timestamp) -> dict:
    """Each horizon's change (`ret`, unrounded) scored against that horizon's earlier changes."""
    return {k: _scored((c / c.shift(n) - 1) * 100, day) for k, n in HORIZONS.items()}


def _line(s: pd.Series, i: int, n: int) -> list:
    """The values of `s` on the n sessions ending at position i, null where none (one per session, so the list stays
    aligned with the sessions)."""
    return [_r(v, 4) for v in s.iloc[max(0, i - n + 1):i + 1]]


def returns(c: pd.Series, day: pd.Timestamp) -> dict:
    i = c.index.get_loc(day)
    out = {k: _ret(c, i, n) for k, n in HORIZONS.items()}
    out["ytd"] = _ytd(c, day)
    return out


def drivers(p: Panel) -> pd.DataFrame:
    """Each driver's daily change on the panel's sessions: y10 in tens of bp (DGS10, no fill: a day FRED has no
    value is no observation), oil and dollar in % (USO, UUP), credit in pp (HYG return minus IEF return)."""
    r = p.returns() * 100
    col = (lambda t: r[t] if t in r.columns else pd.Series(np.nan, index=r.index))
    y10 = (p.macro["DGS10"].reindex(p.dates).diff() * 100 / 10 if "DGS10" in p.macro.columns
           else pd.Series(np.nan, index=p.dates))
    return pd.DataFrame({"y10": y10, "oil": col("USO"), "dollar": col("UUP"),
                         "credit": col("HYG") - col("IEF")}, index=p.dates)


def fit(y: pd.Series, x: pd.Series, min_n: int, size: float | None = None) -> dict:
    """Univariate least squares of y on x with an intercept: beta, r2 and n (days with both values); beta's HC1
    standard error (`se`); the driver's typical daily move on those same days (`typical_move`, the median absolute
    change) and the fund's move for a rise of `size` (`per_typical` = beta × size, in %, from the unrounded values;
    `size` is the board's window_typicals value from industries/4, so every fund's figure is for the same size of
    move; without one, typical_move, as in industries/2 and /3); `beta_within_2se`, whether
    |beta| < 2 se, decided on the unrounded values (the stored ones are rounded to 3 places, so the page never
    recomputes it)."""
    ok = np.isfinite(y.to_numpy(dtype=float)) & np.isfinite(x.to_numpy(dtype=float))
    n = int(ok.sum())
    none = {"se": None, "typical_move": None, "per_typical": None, "beta_within_2se": None}
    if n < min_n:
        return {"beta": None, "r2": None, "n": n, "too_few": True} | none
    yv, xv = y.to_numpy(dtype=float)[ok], x.to_numpy(dtype=float)[ok]
    xd, yd = xv - xv.mean(), yv - yv.mean()
    sxx, syy = float(xd @ xd), float(yd @ yd)
    if sxx == 0:
        return {"beta": None, "r2": None, "n": n, "too_few": False, "reason": "the driver did not move"} | none
    beta = float(xd @ yd) / sxx
    r2 = (float(xd @ yd) ** 2 / (sxx * syy)) if syy else 0.0
    e = yd - beta * xd
    se = float(np.sqrt(n / (n - 2) * float((xd ** 2) @ (e ** 2)) / sxx ** 2)) if n > 2 else None
    typical = float(np.median(np.abs(xv)))
    return {"beta": round(beta, 3), "r2": round(r2, 3), "n": n, "too_few": False, "se": _r(se, 3),
            "typical_move": _r(typical, 3), "per_typical": _r0(beta * (typical if size is None else size), 3),
            # beta == 0: a fund (or driver window) that did not move has se 0 too, and no relation is within any band
            "beta_within_2se": bool(abs(beta) < 2 * se or beta == 0) if se is not None else None}


# The funds each driver's daily change is read from (drivers()). While one is held for a payout not applied
# (refetch, unit U-B1b), its one-day return on the disputed date is false, and a fit drops only the held night, not
# that date: the driver's slopes are blank, and the board's missing list says why, once for the driver (the
# reviewer's change 4 and the planner's M4, 2026-12-23).
DRIVER_FUNDS = {"oil": ("USO",), "dollar": ("UUP",), "credit": ("HYG", "IEF")}


def held_drivers(held_back: dict[str, str] | None, basis_stale: dict[str, dict] | None = None) -> dict[str, str]:
    """{driver: the reason its slopes are blank} for each driver one of whose funds is held for a payout, or for a
    close the re-fetched history revises by more than the bound (U-B2b): a pack name by its held-back reason, a
    board-only fund by its re-fetch record's (store.stale_funds)."""
    why_of = {t: r for t, r in (held_back or {}).items() if str(r).startswith(HELD_PREFIXES)}
    for t, x in (basis_stale or {}).items():
        if str((x or {}).get("reason") or "").startswith(HELD_PREFIXES):
            why_of.setdefault(t, x["reason"])
    out = {}
    for d, funds in DRIVER_FUNDS.items():
        why = [f"{t}: {why_of[t]}" for t in funds if t in why_of]
        if why:
            out[d] = "driver held back, " + "; ".join(why)
    return out


def sensitivities(fund_ret: pd.Series, drv: pd.DataFrame, i: int, typicals: dict | None = None,
                  held: dict[str, str] | None = None) -> dict:
    out = {}
    none = {"se": None, "typical_move": None, "per_typical": None, "beta_within_2se": None}
    for w, (size, min_n) in WINDOWS.items():
        lo = max(0, i - size + 1)
        y = fund_ret.iloc[lo:i + 1]
        out[w] = {d: ({"beta": None, "r2": None, "n": 0, "too_few": False, "reason": held[d]} | none
                      if held and d in held else
                      fit(y, drv[d].iloc[lo:i + 1], min_n, typicals[w][d][0] if typicals else None)) for d in DRIVERS}
    return out


def _gap_reason(k: str) -> str:
    if k == "ytd":
        return "no close in the prior year"
    return f"no close {HORIZONS[k]} sessions back"


def _suspect(r: float | None, cls: str) -> str | None:
    """The pack's suspect-move screen (stats/quality.py), applied to a board fund's day."""
    if r is None:
        return None
    x = r / 100
    lim = SUSPECT_MOVE.get(cls, 0.45)
    why = []
    if abs(x) > lim:
        why.append(f"move beyond {lim:.0%} for {'an' if cls[:1] in 'aeiou' else 'a'} {cls} fund")
    if abs(x) > 0.3 and any(abs(1 + x - s) / s < 0.02 for s in SPLIT_RATIOS):
        why.append("price ratio matches a common split")
    return "; ".join(why) or None


def ratio(p: Panel, a: str, b: str, label: str, i: int) -> tuple[dict | None, str | None]:
    """A signal ratio's row, or (None, why) when an input is missing today. Never filled."""
    for t in (a, b):
        if t not in p.close.columns or not np.isfinite(p.close[t].iloc[i]):
            return None, f"no close for {t} on {p.dates[i].date()}"
    q = p.close[a] / p.close[b]
    lvl = float(q.iloc[i])
    year = q.iloc[max(0, i - RATIO_YEAR + 1):i + 1].dropna()
    n = len(year)
    pct = round(float((year <= lvl).mean()) * 100) if n >= RATIO_MIN_N else None
    read_as, also = RATIO_TEXT[f"{a}/{b}"]
    return {"id": f"{a}/{b}", "label": label, "level": round(lvl, 4), "chg_20d": _r(_ret(q, i, 20)),
            "pctile_1y": pct, "n": n, "levels_1y": _line(q, i, RATIO_YEAR), "read_as": read_as,
            "also_moves_with": also}, None


# Each driver's glance-strip row (display.GLANCE) and the factor from its unit there to the unit its beta uses.
DRIVER_GLANCE = {"y10": ("DGS10", 0.1), "oil": ("USO", 1.0), "dollar": ("UUP", 1.0), "credit": ("HYG-IEF", 1.0)}
DRIVER_GAP = {"y10": "no DGS10 value", "oil": "no USO close", "dollar": "no UUP close",
              "credit": "no HYG or IEF close"}


def drivers_today(p: Panel, day: pd.Timestamp, glance: dict | None = None) -> tuple[dict, list[dict]]:
    """Each driver's latest published daily change as the pack's glance strip shows it, in the unit its beta uses
    (y10: the strip's bp / 10). The pack's own `display.glance` row is used when given, so the board and the day's
    strip never show two different moves for one day (FRED may publish the day's DGS10 after the pack was built);
    without one (a pack from before display/1) the row is built by the strip's code on this panel. Returns
    ({driver: {change, observed, stale[, spans, spans_reason, spans_caveat]}}, missing)."""
    from . import display

    stored = {r.get("id"): r for r in (glance or {}).get("rows") or [] if isinstance(r, dict)}
    kinds = {rid: (kind, name) for rid, kind, name in display.GLANCE}
    rets = p.returns()
    out, missing = {}, []
    for d, (rid, factor) in DRIVER_GLANCE.items():
        row = stored.get(rid) or display._row(p, rets, day, rid, *kinds[rid])
        ch = row.get("change")
        # `spans` and its two strings as the row has them: a row stored before spans has none (not recorded).
        spans = {k: row[k] for k in SPANS_KEYS if k in row}
        if ch is None or "missing" in row:
            out[d] = {"change": None, "observed": None, "stale": None, **({"spans": None} if spans else {})}
            missing.append({"driver": d, "reason": f"{DRIVER_GAP[d]} for {day.date()} yet"})
            continue
        out[d] = {"change": _r(float(ch) * factor, 4), "observed": row.get("observed"), "stale": row.get("stale"),
                  **spans}
    return out, missing


SPANS_KEYS = ("spans", "spans_reason", "spans_caveat")


# The driver view's sentences (the planner, 2026-12-03): printed by the page as stored. Co-movement words only.
TYPICAL_TEXT = ("A typical move is the median size of the driver's daily moves, up or down, over the window's "
                "sessions. Each fund's figure is how much it has tended to move on a day the driver rose by that much, "
                "from the line fitted over the window; for a fall of the same size, reverse the sign. Each figure is "
                "computed before either number is rounded, and multiplying the two printed numbers can give a slightly "
                "different answer. "
                "Drivers move together, and the figures do not add up across drivers.")
CLOSES_60_TEXT = ("Each close is the fund's split- and dividend-adjusted close as stored. A fund marked basis_stale had "
                  "a split or dividend on `since` whose history re-fetch failed: closes before `since` are on the old "
                  "basis, and the step from the close before `since` to the close on it includes the split or the "
                  "dividend, not only the market's move.")
# The percentile's legend for a reader (the planner, 2026-12-03): what fund.score.<horizon>.percentile is, in words
# the page prints as stored, with no z; the page draws a rarity mark from the stored percentile and count, never
# from n_as_extreme ÷ n_history.
SCORE_TEXT = ("Each percentile compares the fund's change over that many sessions with its earlier changes of the "
              "same length, up to the last 2,520 of them: it is the share of those earlier changes that were closer "
              "to their median than this one, in either direction, with a tie counted as half. Changes over 5 and "
              "20 sessions share days with their neighbours, and their history holds fewer separate moves than its "
              "count.")
GAP_BEFORE_FIRST = "before the fund's first stored close"
GAP_NONE = "no stored close"
# Each driver's reader unit and decimals: the glance strip's unit for its change (display.UNITS), and the factor
# from the unit its beta uses (drivers()) to that one.
DRIVER_DP = {"bp": 1, "%": 2, "percentage points": 2}


def window_typicals(drv: pd.DataFrame, i: int) -> dict:
    """{window: {driver: (typical, n)}}: the median absolute daily change of each driver over the window's sessions
    where the driver has a value, in the unit its beta uses, and how many such sessions; typical None when n is
    under the window's minimum (the cells' rule, so a null typical means every cell of it is too_few)."""
    out = {}
    for w, (size, min_n) in WINDOWS.items():
        lo = max(0, i - size + 1)
        out[w] = {}
        for d in DRIVERS:
            x = drv[d].iloc[lo:i + 1].to_numpy(dtype=float)
            x = x[np.isfinite(x)]
            out[w][d] = (float(np.median(np.abs(x))) if len(x) >= min_n else None, len(x))
    return out


def driver_moves(today: dict, typicals: dict) -> dict:
    """The driver view's head line, per driver, in the reader's unit: the glance row's name and change unit, today's
    change as drivers_today has it, and the window typicals (the planner, 2026-12-03). The page prints these as
    stored; it never converts a unit."""
    from . import display

    names = {rid: (kind, name) for rid, kind, name in display.GLANCE}
    out = {}
    for d, (rid, factor) in DRIVER_GLANCE.items():
        kind, name = names[rid]
        unit = display.UNITS[kind][1]
        dp = DRIVER_DP[unit]
        t = today[d]
        out[d] = {"label": name, "unit": unit, "strip_id": rid,
                  "change": None if t["change"] is None else _r0(t["change"] / factor, dp),
                  "observed": t["observed"], "stale": t["stale"],
                  "typical": {w: _typical_head(typicals[w][d], factor, dp, WINDOWS[w][1]) for w in WINDOWS},
                  **{k: t[k] for k in SPANS_KEYS if k in t}}   # beside the "N× typical" the page draws from it
    return out


def _typical_head(t: tuple, factor: float, dp: int, min_n: int) -> dict:
    """One window's head-line typical, in the reader's unit, shaped as a cell's too_few: {value, n, min_n,
    too_few}; value null exactly when too_few (n under min_n), so the page can say "N sessions, M needed"."""
    value, n = t
    return {"value": None if value is None else _r0(value / factor, dp), "n": n, "min_n": min_n,
            "too_few": value is None}


def closes_gaps(c: pd.Series, i: int, n: int) -> list[dict]:
    """The runs of sessions in the fund's `_line(c, i, n)` with no close: [{from, to, reason}], the reason being
    GAP_BEFORE_FIRST for sessions before its first stored close, else GAP_NONE."""
    part = c.iloc[max(0, i - n + 1):i + 1]
    first = c.first_valid_index()
    runs: list[dict] = []
    for d, v in part.items():
        if np.isfinite(v):
            continue
        why = GAP_BEFORE_FIRST if first is None or d < first else GAP_NONE
        day = str(d.date())
        if runs and runs[-1]["reason"] == why and runs[-1]["_next"] == d:
            runs[-1]["to"] = day
        else:
            runs.append({"from": day, "to": day, "reason": why})
        nxt = part.index.get_loc(d) + 1
        runs[-1]["_next"] = part.index[nxt] if nxt < len(part) else None
    return [{k: v for k, v in r.items() if k != "_next"} for r in runs]


def board(panel: Panel, asof, pack_hash: str, held_back: dict[str, str] | None = None,
          basis_stale: dict[str, dict] | None = None, glance: dict | None = None) -> dict:
    """The C.2 board for `asof`. `panel` holds the industry funds (load_panel(industry=True)); `held_back` is the
    pack's held-back names with their reasons (such a fund is listed under `missing` with that reason);
    `basis_stale` is store.stale_funds(asof): a fund whose re-fetch after a split or dividend has failed is shown
    with `basis_stale` = {since, reason} (the planner, 2026-12-02). `glance` is the pack's display.glance, for
    drivers_today."""
    day = pd.Timestamp(asof).normalize()
    p = panel.asof(day)
    i = p.dates.get_loc(day)
    held_back = held_back or {}
    basis_stale = basis_stale or {}
    spy = p.close[REFERENCE] if REFERENCE in p.close.columns else pd.Series(np.nan, index=p.dates)
    spy_ret = returns(spy, day)
    drv = drivers(p)
    typicals = window_typicals(drv, i)
    held = held_drivers(held_back, basis_stale)
    daily = p.returns() * 100
    rows, missing = [], []
    for f in funds():
        inst = f["inst"]
        t = inst.ticker
        if t not in p.close.columns or p.close[t].dropna().empty:
            missing.append({"ticker": t, "reason": "no stored closes"})
            continue
        c = p.close[t]
        if not np.isfinite(c.iloc[i]):
            missing.append({"ticker": t, "reason": f"no close for {day.date()}"})
            continue
        if t in held_back:
            missing.append({"ticker": t, "reason": held_back[t]})
            continue
        ret = returns(c, day)
        why = _suspect(ret["d1"], inst.asset_class)
        if why:
            missing.append({"ticker": t, "reason": f"held back: {why}"})
            continue
        rows.append({
            "ticker": t, "name": inst.name, "group": f["group"], "label": inst.stands_for,
            "close": _r(c.iloc[i]),
            "ret": {k: _r(v) for k, v in ret.items()},
            "rel_spy": {k: _r(v - spy_ret[k]) if v is not None and spy_ret[k] is not None else None
                        for k, v in ret.items()},
            "score": scores(c, day),
            "sens": sensitivities(daily[t], drv, i, typicals, held),
            "closes_60": _line(c, i, CLOSES_N),
            "closes_60_gaps": closes_gaps(c, i, CLOSES_N),
            # A split or dividend whose re-fetch failed: the stored closes are on the old basis since `since`, so
            # returns spanning it include the dividend drop or the split (the 30% screen misses a dividend).
            "basis_stale": basis_stale.get(t),
            "missing": [{"field": f"ret.{k}", "reason": _gap_reason(k)} for k, v in ret.items() if v is None],
        })
    today, gaps = drivers_today(p, day, glance)
    # One entry per driver: a held driver's is the payout's, replacing any other (the planner's M4).
    missing += [g for g in gaps if g.get("driver") not in held]
    missing += [{"driver": d, "reason": why} for d, why in sorted(held.items())]
    moves = driver_moves(today, typicals)
    ratios = []
    for a, b, label in RATIOS:
        row, why = ratio(p, a, b, label, i)
        if row is None:
            missing.append({"ratio": f"{a}/{b}", "reason": why})
        else:
            ratios.append(row)
    return {"asof": str(day.date()), "pack_hash": pack_hash, "version": VERSION, "label": LABEL,
            "funds": rows, "ratios": ratios, "units": UNITS, "missing": missing, "drivers_today": today,
            "driver_moves": moves, "typical_text": TYPICAL_TEXT, "closes_60_text": CLOSES_60_TEXT,
            "score_text": SCORE_TEXT,
            "sessions_60": [str(d.date()) for d in p.dates[max(0, i - CLOSES_N + 1):i + 1]],
            "sessions_250": [str(d.date()) for d in p.dates[max(0, i - RATIO_YEAR + 1):i + 1]],
            "read_as_note": READ_AS_NOTE, "r2_negligible_below": R2_NEGLIGIBLE}
