"""GDELT GKG news coverage by theme code (data/gkg.py): no network."""

import io
import json
import zipfile

import pandas as pd
import pytest

from mca.data import gdelt, gkg, http


def _record(themes=""):
    cols = [""] * gkg.N_COLS
    cols[gkg.THEMES] = themes
    return "\t".join(cols)


LINES = [
    _record("ECON_INFLATION;EPU_POLICY_FEDERAL_RESERVE;"),
    _record("EPU_CATS_TRADE_POLICY;ECON_TRADE_DISPUTE;WB_698_TRADE"),     # two trade codes: one record
    _record("ECON_OILPRICE"),
    _record("ECON_CENTRALBANK;TAX_FNCACT"),                               # a generic central-bank theme only
    _record(""),
    "too\tfew\tcolumns",
]


def _zip(lines):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("x.gkg.csv", "\n".join(lines) + "\n")
    return buf.getvalue()


def test_every_doc_topic_is_mapped_renamed_or_named_not_covered():
    old = set(gdelt.TOPICS)
    here = {gkg.RENAMED.get(t, t) for t in old}
    assert here == set(gkg.THEME_MAP) | set(gkg.NOT_COVERED)
    assert not set(gkg.THEME_MAP) & set(gkg.NOT_COVERED)
    assert all(codes for codes in gkg.THEME_MAP.values())


def test_count_lines_matches_whole_codes_once_per_record():
    n, c = gkg.count_lines(LINES)
    assert n == 5                                                          # the short line is not a record
    assert c == {"inflation": 1, "federal_reserve": 1, "trade_policy": 1, "oil_price": 1, "debt_ceiling": 0}
    # A code is matched whole: a longer code that contains it does not count.
    assert gkg.count_lines([_record("ECON_INFLATION_EXPECTATIONS")])[1]["inflation"] == 0


def test_slot_urls_are_the_24_hourly_files_of_the_utc_day_over_https():
    u = gkg.slot_urls("2026-11-30")
    assert len(u) == 24 and u[0] == "https://data.gdeltproject.org/gdeltv2/20261130000000.gkg.csv.zip"
    assert u[1].endswith("20261130010000.gkg.csv.zip") and u[-1].endswith("20261130230000.gkg.csv.zip")


def test_a_day_needs_enough_files_and_missing_slots_are_counted_not_filled():
    z = _zip(LINES)
    dc = gkg.day_counts("2026-11-30", get=lambda url: z)
    assert dc["files_read"] == 24 and dc["records"] == 5 * 24 and dc["counts"]["inflation"] == 24
    assert gkg.shares(dc)["inflation"] == pytest.approx(20.0)
    # Five slots missing (404) or unreadable: 19 files read, under MIN_FILES, so no value.
    bad = set(gkg.slot_urls("2026-11-30")[:5])
    dc = gkg.day_counts("2026-11-30", get=lambda url: None if url in bad else z)
    assert dc["files_read"] == 19 and len(dc["files_missing"]) == 5 and gkg.shares(dc) is None
    dc = gkg.day_counts("2026-11-30", get=lambda url: b"not a zip" if url in bad else z)
    assert dc["files_read"] == 19 and gkg.shares(dc) is None


def test_coverage_keeps_the_doc_contract_and_stops_at_a_refusal():
    z = _zip(LINES)
    df = gkg.coverage(["2026-11-29", "2026-11-30"], get=lambda url: z)
    assert list(df.columns) == list(gkg.THEME_MAP) and len(df) == 2
    assert df.loc[pd.Timestamp("2026-11-30"), "oil_price"] == pytest.approx(20.0)
    assert df.attrs["missing"] == [] and df.attrs["refused"] is None
    assert df.attrs["not_covered"] == list(gkg.NOT_COVERED)
    assert df.attrs["days"]["2026-11-30"] == {"files_read": 24, "files_missing": 0, "records": 120}
    calls = []

    def refuse(url):
        calls.append(url)
        raise gkg.Refused("GDELT refused a GKG file (HTTP 429)")

    df = gkg.coverage(["2026-11-29", "2026-11-30"], get=refuse)
    assert len(calls) == 1 and df.empty and df.attrs["refused"].endswith("(HTTP 429)")
    assert df.attrs["missing"] == list(gkg.THEME_MAP)


def test_fetch_reads_404_as_missing_and_403_or_429_as_a_refusal(monkeypatch):
    class R:
        def __init__(self, code):
            self.status_code, self.content = code, b"zip"

    codes = iter([200, 404, 429, 403, 500])
    monkeypatch.setattr(gkg.http, "session", lambda: type("S", (), {"get": lambda self, u, timeout, allow_redirects=True: R(next(codes))})())
    assert gkg.fetch("u/a") == b"zip" and gkg.fetch("u/b") is None
    for _ in range(2):
        with pytest.raises(gkg.Refused):
            gkg.fetch("u/c")
    with pytest.raises(http.SourceError):
        gkg.fetch("u/d")


def test_the_citation_is_an_object_with_an_https_url():
    assert set(gkg.CITATION) == {"text", "url"}
    assert gkg.CITATION["text"] == "The GDELT Project" and gkg.CITATION["url"] == "https://www.gdeltproject.org/"
    assert gkg.CITATION["url"].startswith("https://") and "<" not in gkg.CITATION["text"]


def _corrupt(z: bytes) -> bytes:
    """Flip bytes in the middle of the compressed data, as a damaged download would."""
    b = bytearray(z)
    start = 30 + len("x.gkg.csv")                       # after the local file header and its name
    for i in range(start + 5, start + 25):
        b[i] ^= 0xFF
    return bytes(b)


@pytest.mark.parametrize("exc", [RuntimeError("File is encrypted, password required"), NotImplementedError(),
                                 EOFError(), ValueError("bad"), OSError("disk")])
def test_any_failure_reading_a_file_makes_only_that_slot_missing(monkeypatch, exc):
    good = _zip(LINES * 40)
    bad_url = gkg.slot_urls("2026-11-30")[3]
    real = gkg.read_zip

    def read(content):
        if content == b"BAD":
            raise exc
        return real(content)

    monkeypatch.setattr(gkg, "read_zip", read)
    dc = gkg.day_counts("2026-11-30", get=lambda url: b"BAD" if url == bad_url else good)
    assert dc["files_read"] == 23 and dc["files_missing"] == [bad_url.rsplit("/", 1)[-1]]
    assert dc["records"] == 23 * 200                     # nothing of the failed file is counted


def test_corrupt_compressed_data_is_a_missing_slot_and_counts_nothing():
    good = _zip(LINES * 400)
    bad = _corrupt(good)
    bad_url = gkg.slot_urls("2026-11-30")[0]
    dc = gkg.day_counts("2026-11-30", get=lambda url: bad if url == bad_url else good)
    assert dc["files_read"] == 23 and len(dc["files_missing"]) == 1 and dc["records"] == 23 * 2000


def test_a_redirect_is_not_followed_and_is_a_missing_slot(monkeypatch):
    seen = {}

    class R:
        status_code, content = 302, b""

    def get(self, url, timeout, allow_redirects=True):
        seen["allow_redirects"] = allow_redirects
        return R()

    monkeypatch.setattr(gkg.http, "session", lambda: type("S", (), {"get": get})())
    assert gkg.fetch("https://data.gdeltproject.org/gdeltv2/x.gkg.csv.zip") is None
    assert seen["allow_redirects"] is False


def test_foreign_sources_names_stored_news_series_from_another_source():
    assert gkg.foreign_sources({}) == {}
    assert gkg.foreign_sources({"news:inflation": {"gdelt_gkg"}}) == {}
    assert gkg.foreign_sources({"news:inflation": {"gdelt", "gdelt_gkg"}, "news:oil_price": {"gdelt_gkg"}}) == {
        "news:inflation": ["gdelt"]}


def test_write_refuses_cleanly_without_insert_only_methods_or_beside_another_source(monkeypatch, capsys, tmp_path):
    from mca import cli

    def no_fetch(*a, **k):
        raise AssertionError("nothing is fetched before a refusal")

    monkeypatch.setattr(gkg, "coverage", no_fetch)
    a = type("A", (), {"write": True, "start": "2026-11-30", "end": None, "reports": str(tmp_path)})()

    class Old:                      # only upsert_macro, which would overwrite
        def upsert_macro(self, df):
            raise AssertionError("never called")

    monkeypatch.setattr(cli, "_store", lambda s: Old())
    assert cli.cmd_gkg(a, None) == 2 and "insert_macro_if_absent" in capsys.readouterr().out

    class Mixed:
        def macro_sources(self, prefix):
            assert prefix == "news:"
            return {"news:inflation": {"gdelt"}}

        def insert_macro_if_absent(self, df):
            raise AssertionError("never called")

    monkeypatch.setattr(cli, "_store", lambda s: Mixed())
    assert cli.cmd_gkg(a, None) == 2 and "another source" in capsys.readouterr().out
    assert not list(tmp_path.iterdir())


def test_write_inserts_only_and_reports_what_the_store_inserted(monkeypatch, capsys, tmp_path):
    from mca import cli

    z = _zip(LINES)
    monkeypatch.setattr(gkg, "fetch", lambda url, timeout=120: z)
    monkeypatch.setattr(gkg.coverage, "__defaults__", (gkg.fetch, gkg.THEME_MAP))
    sent = {}

    class Store:
        def macro_sources(self, prefix):
            return {"news:inflation": {"gdelt_gkg"}}

        def insert_macro_if_absent(self, df):
            sent["df"] = df
            return 3

    monkeypatch.setattr(cli, "_store", lambda s: Store())
    a = type("A", (), {"write": True, "start": "2026-11-30", "end": None, "reports": str(tmp_path)})()
    assert cli.cmd_gkg(a, None) == 0
    df = sent["df"]
    assert set(df["source"]) == {"gdelt_gkg"} and set(df["series"]) == {f"news:{t}" for t in gkg.THEME_MAP}
    assert json.loads((tmp_path / "gkg.json").read_text())["written"] == 3
