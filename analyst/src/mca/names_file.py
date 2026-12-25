"""What each instrument the page can show is called and what kind it is, written to one file for the page
(web/data/instruments.json): every universe instrument, then the other S&P 500 members (the movers and the
index drivers can be any member). Names are as listed on the day the lists were read, not as of a stored day.

Built from universe.py and listed_names.py; nothing is fetched and no stored data is read. From analyst/:
python -c "from mca import names_file; names_file.write()"
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from .listed_names import LISTS, READ
from .universe import SECTOR_OF, UNIVERSE

PATH = Path(__file__).parents[3] / "web" / "data" / "instruments.json"
LONG = 30     # a longer name also gets a short one, when the rule below makes it shorter
_BRACKET = re.compile(r"^(.*\S)\s+\((.+)\)$")
_LEGAL = re.compile(r",?\s+(?:Inc\.?|Corp\.?|Corporation|Company|Holdings?|Ltd\.?|Limited|plc|N\.V\.)$")
TURNED = {"Lilly (Eli)": "Eli Lilly"}     # the list's only name with a first name in brackets: named, not a rule


def tidy(name: str) -> str:
    """The list's name as a reader would write it: "Home Depot (The)" is "Home Depot". A share class stays, since it
    tells two instruments of one company apart. Any other bracket is left as listed, and the test then fails."""
    m = _BRACKET.match(name)
    return TURNED.get(name) or (m[1] if m and m[2] == "The" else name)


def short(name: str) -> str | None:
    """A long name without the legal words at its end, or None when the name is not long or the rule drops nothing."""
    if len(name) <= LONG:
        return None
    s = name
    while _LEGAL.search(s):
        s = _LEGAL.sub("", s)
    return s if s != name else None


def _listed() -> dict[str, tuple[str, str, str, str]]:
    """ticker -> (name, sector, sub-industry, the list it is from)."""
    return {t: (name, sector, sub, key) for key, (_, rows) in LISTS.items() for t, name, sector, sub in rows}


def _row(ticker: str, name: str, kind: str, source: str, listed: str | None = None, sector: str | None = None,
         sub: str | None = None, stands_for: str | None = None) -> dict:
    row = {"ticker": ticker, "name": name, "short_name": short(name), "listed": listed, "kind": kind,
           "sector": sector or None, "sub_industry": sub or None, "stands_for": stands_for or None, "source": source}
    return {k: v for k, v in row.items() if v is not None}


def build() -> dict:
    """instruments: one row per ticker. source: the key in `sources` its name and sub-industry were read from; the
    code's own list ("universe") gives a fund's name and a universe stock's sector. listed: the name exactly as the
    list writes it, which is how a pack names a member outside the universe. A field with nothing to say is left out."""
    listed = _listed()
    rows = []
    for i in UNIVERSE:
        if i.asset_class != "stock":
            rows.append(_row(i.ticker, i.name, i.asset_class, "universe", stands_for=i.stands_for))
        elif i.ticker in listed:
            name, _, sub, key = listed[i.ticker]
            rows.append(_row(i.ticker, tidy(name), "stock", key, name, SECTOR_OF.get(i.ticker), sub))
        else:
            rows.append(_row(i.ticker, i.ticker, "stock", "universe", sector=SECTOR_OF.get(i.ticker)))
    have = {r["ticker"] for r in rows}
    rows += [_row(t, tidy(name), "stock", key, name, sector, sub)
             for t, (name, sector, sub, key) in sorted(listed.items()) if t not in have]
    sources = {"universe": "analyst/src/mca/universe.py", **{key: address for key, (address, _) in LISTS.items()}}
    return {"note": "Written by mca.names_file from universe.py and listed_names.py; do not edit by hand.",
            "read": READ, "sources": sources, "instruments": rows}


def text() -> str:
    """The file: one row a line, so a changed name is a one-line change."""
    d = build()
    head = json.dumps({k: v for k, v in d.items() if k != "instruments"}, indent=1, ensure_ascii=False)[:-2]
    rows = ",\n".join("  " + json.dumps(r, ensure_ascii=False) for r in d["instruments"])
    return f'{head},\n "instruments": [\n{rows}\n ]\n}}\n'


def write(path: str | Path = PATH) -> None:
    Path(path).write_text(text(), encoding="utf-8")
