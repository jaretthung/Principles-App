"""The names the page shows beside a ticker (web/data/instruments.json), written by mca.names_file from
universe.py and the lists read on one day (mca/listed_names.py)."""

import ast
import json
from pathlib import Path

import pytest

from mca import names_file
from mca.listed_names import LISTS
from mca.universe import BY_TICKER, SECTOR_FUNDS, SECTOR_OF, UNIVERSE

FILE = Path(__file__).parents[2] / "web" / "data" / "instruments.json"
SRC = Path(names_file.__file__).parent
# Companies the list itself calls by their ticker.
CALLED_BY_TICKER = {"IBM", "MSCI"}
# Every listed name that ends in a bracket, and what the page prints. A list read later with a new form fails here.
BRACKETS = {
    "Alphabet Inc. (Class A)": "Alphabet Inc. (Class A)", "Alphabet Inc. (Class C)": "Alphabet Inc. (Class C)",
    "Coca-Cola Company (The)": "Coca-Cola Company", "Cooper Companies (The)": "Cooper Companies",
    "Estée Lauder Companies (The)": "Estée Lauder Companies", "Fox Corporation (Class A)": "Fox Corporation (Class A)",
    "Fox Corporation (Class B)": "Fox Corporation (Class B)", "Hartford (The)": "Hartford",
    "Hershey Company (The)": "Hershey Company", "Home Depot (The)": "Home Depot", "Lilly (Eli)": "Eli Lilly",
    "News Corp (Class A)": "News Corp (Class A)", "News Corp (Class B)": "News Corp (Class B)",
    "J.M. Smucker Company (The)": "J.M. Smucker Company", "Travelers Companies (The)": "Travelers Companies",
    "Walt Disney Company (The)": "Walt Disney Company",
}


@pytest.fixture(scope="module")
def rows():
    return {r["ticker"]: r for r in json.loads(FILE.read_text(encoding="utf-8"))["instruments"]}


def test_the_file_is_what_the_code_writes_byte_for_byte():
    assert FILE.read_bytes() == names_file.text().encode("utf-8"), (
        'web/data/instruments.json is stale: from analyst/, python -c "from mca import names_file; names_file.write()"')
    assert json.loads(names_file.text()) == names_file.build()


def test_every_instrument_has_one_row_and_a_name_that_is_not_its_ticker(rows):
    listed = [t for _, lines in LISTS.values() for t, *_ in lines]
    assert len(listed) == len(set(listed)), "a ticker is in two lists"
    everyone = [r["ticker"] for r in names_file.build()["instruments"]]
    assert len(everyone) == len(set(everyone)) and set(everyone) == {i.ticker for i in UNIVERSE} | set(listed)
    assert {t for t, r in rows.items() if r["name"] == t} == CALLED_BY_TICKER
    assert all(r["name"] == r["name"].strip() and r["name"] for r in rows.values())


def test_the_file_and_the_universe_agree(rows):
    for i in UNIVERSE:
        r = rows[i.ticker]
        assert r["kind"] == i.asset_class
        if i.asset_class == "stock":
            assert r["sector"] == SECTOR_OF[i.ticker]
            assert "stands_for" not in r
        else:
            assert (r["name"], r["stands_for"], r["source"]) == (i.name, i.stands_for, "universe")
    of_list = {t: sector for _, lines in LISTS.values() for t, _, sector, _ in lines if sector}
    assert not {t: (s, SECTOR_OF[t]) for t, s in of_list.items() if t in SECTOR_OF and SECTOR_OF[t] != s}
    assert set(of_list.values()) == set(SECTOR_FUNDS)


def test_every_row_says_where_it_was_read_and_only_non_members_lack_an_industry(rows):
    d = names_file.build()
    assert d["read"] == "2026-12-25" and set(d["sources"]) == {"universe", *LISTS}
    assert all("&oldid=" in address for address, _ in LISTS.values()), "a source names the version that was read"
    assert {r["source"] for r in rows.values()} == set(d["sources"])
    assert {t for t, r in rows.items() if r["kind"] == "stock" and "sub_industry" not in r} == {
        "TSM", "ASML", "ARM", "IONQ", "REAL"}
    assert len(LISTS["sp500"][1]) == 503


def test_a_bracket_at_the_end_of_a_listed_name_is_one_the_rule_knows(rows):
    listed = {name: t for _, lines in LISTS.values() for t, name, *_ in lines}
    assert {n for n in listed if n.endswith(")")} == set(BRACKETS)
    for name, said in BRACKETS.items():
        assert names_file.tidy(name) == said
        assert (rows[listed[name]]["listed"], rows[listed[name]]["name"]) == (name, said)
    for name, t in listed.items():
        assert rows[t]["listed"] == name
        if name not in BRACKETS:
            assert rows[t]["name"] == name
    assert names_file.tidy("Smith (John)") == "Smith (John)"     # turned round only when named in TURNED


def test_a_short_name_is_given_only_when_a_long_name_loses_legal_words(rows):
    assert {t: r["short_name"] for t, r in rows.items() if "short_name" in r} == {
        "TSM": "Taiwan Semiconductor Manufacturing"}
    assert names_file.short("Some Quite Long Company Name Holdings, Inc.") == "Some Quite Long Company Name"
    assert names_file.short("Packaging Corporation of America") is None      # nothing at its end to drop
    assert names_file.short("Apple Inc.") is None                            # not long
    assert names_file.short("x" * 27 + " plc") == "x" * 27                   # 31 characters
    assert names_file.short("x" * 26 + " plc") is None                       # 30 characters
    shown = [r.get("short_name", r["name"]) for r in rows.values()]
    assert len(shown) == len(set(shown)) and all(shown)


def test_a_stock_no_list_names_keeps_its_ticker(monkeypatch):
    kept = {k: (a, [x for x in lines if x[0] != "AAPL"]) for k, (a, lines) in LISTS.items()}
    monkeypatch.setattr(names_file, "LISTS", kept)
    assert [r for r in names_file.build()["instruments"] if r["ticker"] == "AAPL"] == [
        {"ticker": "AAPL", "name": "AAPL", "kind": "stock", "sector": "Information Technology", "source": "universe"}]


def test_nothing_else_in_the_package_reads_the_listed_names():
    """The brief's checker takes a stored company name for the company, so a name here must not reach it."""
    def imports(path):
        for n in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(n, ast.ImportFrom):
                yield from [(n.module or "").split(".")[-1], *(a.name for a in n.names)]
            elif isinstance(n, ast.Import):
                yield from (a.name.split(".")[-1] for a in n.names)

    readers = {m: {p.name for p in SRC.rglob("*.py") if m in set(imports(p))} for m in ("listed_names", "names_file")}
    assert readers == {"listed_names": {"names_file.py"}, "names_file": set()}
    assert BY_TICKER["AAPL"].name == "AAPL"
