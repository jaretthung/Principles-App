"""FRED terms probe (data/fredterms.py, mca fredterms): no network, no key."""

import json
from pathlib import Path

from mca import cli
from mca.data import fredterms, http

NOTES = ("The ICE BofA Option-Adjusted Spreads (OASs) are the calculated spreads. "
         "Copyright, 2026, ICE Data Indices. Reproduction of this data in any form is prohibited except with the "
         "prior written permission of ICE Data Indices. When this data is used in a publication, please use the "
         "following citation: ICE BofA. Data are daily.")


def fake_get(responses):
    calls = []

    def get(path, **params):
        calls.append((path, params["series_id"]))
        r = responses.get((path, params["series_id"]))
        if isinstance(r, Exception):
            raise r
        return r

    return get, calls


def test_terms_sentences_keeps_only_the_sentences_about_copyright_or_permission():
    got = fredterms.terms_sentences(NOTES)
    assert got == ["Copyright, 2026, ICE Data Indices.",
                   ("Reproduction of this data in any form is prohibited except with the prior written permission "
                    "of ICE Data Indices.")]
    assert fredterms.terms_sentences("Data are daily. Units are percent.") == []
    assert fredterms.terms_sentences(None) == []


def test_read_series_keeps_full_notes_and_the_release_and_reports_an_error():
    get, calls = fake_get({
        ("series", "BAMLH0A0HYM2"): {"seriess": [{"title": "HY OAS", "units": "Percent", "notes": NOTES}]},
        ("series/release", "BAMLH0A0HYM2"): {"releases": [{"id": 209, "name": "ICE BofA Indices",
                                                           "link": "https://www.ice.com", "notes": None}]},
        ("series", "DGS10"): http.SourceError("FRED answered 500"),
    })
    r = fredterms.read_series("BAMLH0A0HYM2", "k", get, pause=0)
    assert r["notes"] == NOTES and r["release"]["name"] == "ICE BofA Indices"
    assert len(r["terms_in_series_notes"]) == 2 and r["terms_in_release_notes"] == []
    bad = fredterms.read_series("DGS10", "k", get, pause=0)
    assert bad["error"] == "FRED answered 500" and "terms_in_series_notes" not in bad
    assert calls == [("series", "BAMLH0A0HYM2"), ("series/release", "BAMLH0A0HYM2"), ("series", "DGS10")]


def test_report_lists_the_series_with_terms_wording_and_the_errors():
    get, _ = fake_get({
        ("series", "A"): {"seriess": [{"title": "a", "notes": NOTES}]},
        ("series/release", "A"): {"releases": [{"name": "r"}]},
        ("series", "B"): {"seriess": [{"title": "b", "notes": "Plain."}]},
        ("series/release", "B"): {"releases": [{"name": "r", "notes": "Copyright S&P Dow Jones Indices LLC."}]},
        ("series", "C"): {"seriess": [{"title": "c", "notes": "Plain."}]},
        ("series/release", "C"): {"releases": []},
    })
    res = fredterms.report("k", ["A", "B", "C"], get, pause=0)
    assert res["with_terms_wording"] == ["A", "B"] and res["errors"] == {}
    assert res["series"][2]["release"] == {"id": None, "name": None, "link": None, "notes": None}


def test_the_series_list_covers_the_panel_and_the_index_twins():
    ids = fredterms.series_ids()
    assert {"BAMLH0A0HYM2", "VIXCLS", "SP500", "DJIA", "NASDAQ100"} <= set(ids)
    assert len(ids) == len(set(ids))


def test_the_api_terms_page_is_read_once_and_a_refusal_is_recorded():
    class R:
        def __init__(self, code, text=""):
            self.status_code, self.text = code, text

    class S:
        def __init__(self, r):
            self.r, self.calls = r, 0

        def get(self, url, timeout):
            self.calls += 1
            if isinstance(self.r, Exception):
                raise self.r
            return self.r

    ok = S(R(200, "<html><style>x{}</style><h1>Terms</h1><p>You may &amp; may not.</p></html>"))
    assert fredterms.read_api_terms(ok) == (f"{fredterms.API_TERMS_URL}: HTTP 200", "Terms\nYou may & may not.")
    refused = S(R(403))
    assert fredterms.read_api_terms(refused) == (f"{fredterms.API_TERMS_URL}: HTTP 403", None) and refused.calls == 1
    assert fredterms.read_api_terms(S(ConnectionError("reset")))[0].endswith("ConnectionError")


def test_the_command_needs_the_key_and_writes_both_reports(monkeypatch, tmp_path, capsys):
    a = type("A", (), {"reports": str(tmp_path)})()
    assert cli.cmd_fredterms(a, type("S", (), {"fred_key": None})()) == 0
    assert "FRED_API_KEY is not set" in capsys.readouterr().out and not list(tmp_path.iterdir())
    monkeypatch.setattr(fredterms, "report", lambda key: {"series": [{"id": "A", "title": "a",
                        "release": {"name": "r"}, "terms_in_series_notes": ["Copyright X."],
                        "terms_in_release_notes": []}], "with_terms_wording": ["A"], "errors": {}})
    monkeypatch.setattr(fredterms, "read_api_terms", lambda: ("u: HTTP 403", None))
    assert cli.cmd_fredterms(a, type("S", (), {"fred_key": "k"})()) == 0
    out = capsys.readouterr().out
    assert "    Copyright X." in out and "API terms page: u: HTTP 403" in out
    assert json.loads((tmp_path / "fredterms.json").read_text())["api_terms"] == "u: HTTP 403"
    assert (tmp_path / "fredterms_api_terms.txt").read_text() == "u: HTTP 403\n"


def test_the_manual_task_is_offered_and_no_model_key_reaches_it():
    wf = (Path(__file__).resolve().parents[2] / ".github" / "workflows" / "manual.yml").read_text()
    options = wf[wf.index("options: [") + len("options: ["):].split("]", 1)[0].split(", ")
    assert "fredterms" in options
    key = next(line.strip() for line in wf.splitlines() if line.strip().startswith("ANTHROPIC_API_KEY:"))
    assert "fredterms" not in key                       # the model key's two routes are unchanged
    assert "FRED_API_KEY: ${{ secrets.FRED_API_KEY }}" in wf


def test_a_malformed_answer_marks_that_series_and_the_rest_are_read():
    get, _ = fake_get({
        ("series", "A"): {"seriess": "not a list"},                     # a string where a list belongs
        ("series", "B"): ["not", "a", "dict"],
        ("series", "C"): {"seriess": [{"title": "c", "notes": "Copyright X."}]},
        ("series/release", "C"): {"releases": [None]},                   # a null where an object belongs
        ("series", "D"): {"seriess": [{"title": "d", "notes": "Copyright D."}]},
        ("series/release", "D"): {"releases": [{"name": "r"}]},
    })
    res = fredterms.report("k", ["A", "B", "C", "D"], get, pause=0)
    assert set(res["errors"]) == {"A", "B", "C"}
    assert all(v.startswith("unexpected answer from FRED") for v in res["errors"].values())
    assert res["with_terms_wording"] == ["D"]


def test_a_json_decode_error_from_fred_is_an_error_for_that_series_only():
    def get(path, **params):
        raise ValueError("Expecting value: line 1 column 1 (char 0)")    # what requests raises for a non-JSON body

    r = fredterms.read_series("A", "k", get, pause=0)
    assert r["error"] == "unexpected answer from FRED (ValueError)"
