"""Write web/fixtures/briefs.json from the analyst's synthetic market.

Each fixture mirrors a row of the `briefs` table (date, status, pack_hash,
data_pack, text_plain), so swapping the fixture for the live query changes one module.
Run from the repo root with the analyst's virtualenv:

    analyst/.venv/bin/python web/scripts/make_fixtures.py

Synthetic data: a made-up market with planted shocks. It exercises the
reading view; nothing in it describes real markets.
"""

from __future__ import annotations

import json
from pathlib import Path

from mca.brief import pack_hash, sample
from mca.pipeline import attach_timing, run_day
from mca.report import render
from mca.stats import timing
from mca.synthetic import intraday_sessions, make_panel

OUT = Path(__file__).resolve().parents[1] / "fixtures" / "briefs.json"


def main() -> None:
    # The analyst's sample days, with the same synthetic 5-minute timing attached as
    # mca.brief.sample._packs, so each pack equals the one its sample brief was rendered
    # from and hashes the same (analyst/fixtures/rendered-briefs.json).
    panel, plants = make_panel()
    rows = []
    for i, d in enumerate(sample.fixture_days(plants)):
        res = run_day(panel, d)
        need = timing.tickers_needed(res.cards)
        missing = (need[-1],) if str(d) == "2024-10-11" and need else ()
        attach_timing(res, panel, intraday_sessions(panel, d, need, sample.GAP_SHARE[i], missing))
        pack = res.data_pack()
        rows.append({
            "date": res.date.date().isoformat(),
            "status": "stats_only",
            # Hashed once, here, as the analyst does when it saves a pack (briefs.pack_hash).
            "pack_hash": pack_hash(pack),
            "data_pack": pack,
            "text_plain": render(res),
        })
    rows.sort(key=lambda r: r["date"], reverse=True)
    OUT.write_text(json.dumps({"synthetic": True, "briefs": rows}, indent=1) + "\n")
    for r in rows:
        ch = r["data_pack"]["chance"]
        print(r["date"], ch["verdict"], ch["flags"], len(r["data_pack"]["cards"]))


if __name__ == "__main__":
    main()
