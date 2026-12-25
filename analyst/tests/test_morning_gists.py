"""The gist under each source: what the check is asked about it, and what a failed one changes (its own line, and
nothing else). Replies are test_morning_run's; no model is called and no address is asked."""

from __future__ import annotations

import copy
import json

import pytest
from mca.morning import check as K
from mca.morning import contract as C
from mca.morning import cost, passages, read
from mca.morning import draft as D
from mca.morning import run as M
from test_morning_read import _steps
from test_morning_run import (
    DAY,
    FED,
    MENU,
    RATES,
    SUPPORTED,
    URL,
    _client,
    _go,
    _store,
    check_reply,
    draft,
    read_replies,
    write_reply,
)

GISTS = ("Governor Smith's remarks on inflation at a dinner.", "How two-year Treasury yields have moved this quarter.")
PRINTED = {"gist:1": "supported", "gist:2": "supported"}


def _draft(one=GISTS[0], two=GISTS[1], **over):
    d = draft(**over)
    d["sources"][0]["gist"], d["sources"][1]["gist"] = one, two
    return d


def _run(tmp_path, *writes, check, name="a"):
    """(the run's result, the stored edition, the requests sent, the lines said)."""
    c, f = _client(*read_replies(), *map(write_reply, writes), check)
    s, said = _store(tmp_path / name), []
    out = _go(s, f, say=said.append)
    return out, s.morning_state(DAY)["edition"]["render"], c.sent, said


def _items(sent) -> dict:
    text = sent[-1]["messages"][0]["content"]
    return {i["id"]: i for i in json.loads(text[len("<items>\n"):-len("\n</items>")])["items"]}


def _gists(r) -> list:
    return [s["gist"] for s in r["sources"]]


def _without(r) -> dict:
    """The edition apart from its gists and the time it was written."""
    r = copy.deepcopy(r)
    r.pop("written_at", None)
    for s in r["sources"]:
        del s["gist"]
    return r


def test_a_gist_is_asked_with_its_own_pages_passages_and_printed_on_a_yes(tmp_path):
    out, r, sent, said = _run(tmp_path, _draft(), check=check_reply({**SUPPORTED, **PRINTED}))
    assert out["action"] == "model" and _gists(r) == list(GISTS)
    its = _items(sent)
    assert its["gist:1"]["text"] == GISTS[0] and list(its)[-2:] == ["gist:1", "gist:2"]
    for g, page in (("gist:1", FED), ("gist:2", RATES)):
        assert its[g]["passages"] and all(p in page for p in its[g]["passages"])
    assert out["usage"]["gists"] == {"cited": 2, "asked": 2, "not_printed": 0, "check": 0, "no_passage": 0,
                                     "figure_or_copy": 0, "no_room": 0, "over_ceiling": 0}
    [line] = _steps(said, "gists")
    assert line["by_source"] == {"1": "supported", "2": "supported"} and line["rewrite_spared"] is False


def test_every_gist_failed_is_the_same_edition_with_no_gists(tmp_path):
    _, good, *_ = _run(tmp_path, _draft(), check=check_reply({**SUPPORTED, **PRINTED}), name="good")
    for name, verdicts in (("no", {"gist:1": "contradicted", "gist:2": "not_stated"}), ("silent", {})):
        out, r, _, said = _run(tmp_path, _draft(), check=check_reply({**SUPPORTED, **verdicts}), name=name)
        assert out["action"] == "model" and out["removed"] == [] and C.check(r) == []
        assert _gists(r) == [None, None] and _without(r) == _without(good)
        assert (out["usage"]["gists"]["asked"], out["usage"]["gists"]["check"]) == (2, 2)
        [n] = _steps(said, "sentences")
        assert n["written"] == n["printed"] == 4


def test_a_gist_told_of_another_page_has_no_passage_and_is_not_asked(tmp_path):
    out, r, sent, _ = _run(tmp_path, _draft(one=GISTS[1]), check=check_reply({**SUPPORTED, **PRINTED}))
    assert "gist:1" not in _items(sent) and _gists(r) == [None, GISTS[1]]
    assert out["usage"]["gists"]["no_passage"] == 1 and out["usage"]["gists"]["asked"] == 1


def test_a_verdict_nobody_asked_for_prints_no_gist(tmp_path):
    """The check says yes to an id it was not given."""
    d = _draft(one="Inflation was 2.9% in October.")
    out, r, *_ = _run(tmp_path, d, check=check_reply({**SUPPORTED, **PRINTED}))
    assert _gists(r) == [None, GISTS[1]] and out["usage"]["gists"]["figure_or_copy"] == 1


# ------------------------------------------------------------------------------------------- code's own rule for a gist

BAD = {"figure": "Inflation was 2.9% in October.", "copy": "Governor Smith spoke at a dinner in Chicago and took none.",
       "empty": " ", "long": "Governor Smith " + "spoke again and " * 13}


@pytest.mark.parametrize("bad", BAD.values(), ids=BAD)
def test_a_first_draft_with_bad_gists_alone_is_not_written_again(tmp_path, bad):
    assert len(BAD["long"]) > 200
    out, r, sent, said = _run(tmp_path, _draft(one=bad), check=check_reply({**SUPPORTED, **PRINTED}))
    assert out["action"] == "model" and out["result"]["write"]["attempts"] == 1 and out["removed"] == []
    assert _gists(r) == [None, GISTS[1]] and "gist:1" not in _items(sent)
    [one] = _steps(said, "draft 1")
    assert one["only_gists"] is True and _steps(said, "gists")[0]["rewrite_spared"] is True


@pytest.mark.parametrize("bad", BAD.values(), ids=BAD)
def test_a_draft_with_another_problem_goes_back_with_its_gists_listed_and_the_last_ones_are_not_printed(tmp_path, bad):
    d = _draft(one=bad, quick_hits=["Fed Governor Smith took a walk in the park with no page to cite."])
    out, r, sent, said = _run(tmp_path, d, d, check=check_reply({**SUPPORTED, **PRINTED}))
    assert out["action"] == "model" and out["result"]["write"]["attempts"] == 2
    again = sent[-2]["messages"][0]["content"][-1]["text"]
    assert "sources[0].gist: gist:" in again and "quick_hits[0]: cites:" in again
    assert [x["where"] for x in out["removed"]] == ["quick_hits[0]"]
    assert _gists(r) == [None, GISTS[1]] and [s["url"] for s in r["sources"]][0] == URL
    assert _steps(said, "draft 1")[0]["only_gists"] is False and _steps(said, "gists")[0]["rewrite_spared"] is False


def test_a_problem_only_the_schemas_bounds_show_still_sends_the_draft_back(tmp_path):
    d = _draft(one=BAD["figure"])
    d["sources"][1]["publisher"] = "Example Wire " * 7
    out, *_ = _run(tmp_path, d, _draft(), check=check_reply({**SUPPORTED, **PRINTED}))
    assert out["result"]["write"]["attempts"] == 2


def test_a_gist_the_second_draft_mends_is_printed(tmp_path):
    hit = ["Fed Governor Smith took a walk in the park with no page to cite."]
    out, r, *_ = _run(tmp_path, _draft(one=BAD["copy"], quick_hits=hit), _draft(),
                      check=check_reply({**SUPPORTED, **PRINTED}))
    assert out["result"]["write"]["attempts"] == 2 and _gists(r) == list(GISTS)


# ------------------------------------------------------------------------------------------- room, ceiling, ids

def _page(names) -> passages.Page:
    return passages.Page(" ".join(f"In part {i} {n} said {'again and ' * 100}that it was so." for n in names
                                  for i in range(4)))


def _wide(gists: int, names=("Acmea", "Acmeb", "Acmec")) -> tuple[dict, dict]:
    page = _page(names)
    d = {"opener": [], "quick_hits": [], "sources": [{"n": n, "gist": f"What {names[0]} said."}
                                                     for n in range(1, gists + 1)],
         "stories": [{"headline": "x", "why": [f"Then {names[0]} said it {{{{source:{n}}}}}."
                                                for n in range(1, gists + 1)],
                      "what_happened": [f"With {n} {{{{source:1}}}}." for n in names]}]}
    return d, {n: {"page": page} for n in range(1, gists + 1)}


def test_the_sentences_passages_are_the_same_with_and_without_gists(monkeypatch):
    d, info = _wide(4)
    none = D.hide_gists(d, {1, 2, 3, 4})
    total = sum(len(p) for i in K.items(d, info) for p in i["passages"])
    for limit in (K.CHECK_CHARS, total + 4000, total, total - 1, total // 2):
        monkeypatch.setattr(K, "CHECK_CHARS", limit)
        sent = []
        for x in (d, none):
            K.run(None, x, info, lambda client, body: sent.append(body) or check_reply({}), lambda m: None)
        a, b = _items(sent[:1]), _items(sent[1:])
        assert [i for i in b if i.startswith(K.GIST)] == []
        assert {k: v for k, v in a.items() if not k.startswith(K.GIST)} == b
        used = sum(len(p) for i in b.values() for p in i["passages"])
        assert used + sum(len(json.dumps(v, ensure_ascii=False)) for k, v in a.items()
                          if k.startswith(K.GIST)) <= limit


def test_a_gist_with_no_room_or_over_the_ceiling_is_not_asked(monkeypatch):
    d, info = _wide(K.GISTS + 2)
    asked, left = K.gist_items(d, info, 0)
    assert len(asked) == K.GISTS and list(left.values()) == ["over_ceiling"] * 2
    one = len(json.dumps(asked[0], ensure_ascii=False))
    monkeypatch.setattr(K, "CHECK_CHARS", 1000 + 2 * one)
    asked, left = K.gist_items(d, info, 1000)
    assert [i["id"] for i in asked] == ["gist:1", "gist:2"] and set(left.values()) == {"no_room"}
    asked, _ = K.gist_items(d, info, 1001)
    assert [i["id"] for i in asked] == ["gist:1"]


def test_the_most_a_draft_can_ask_leaves_over_half_the_answer_for_the_calls_thinking():
    n = "{{source:1}}"
    s = {"headline": "x", "what_happened": [n] * 3, "why": [n] * 3}
    d = {"opener": [n] * 2, "stories": [s] * C.MAX_STORIES, "quick_hits": [n] * C.MAX_QUICK_HITS}
    its = K.items(d, {1: {"page": None}})
    ids = [i["id"] for i in its] + [f"{K.GIST}{i}" for i in range(20, 20 + K.GISTS)]
    assert len(its) == 43 and K.GISTS == cost.READ_PAGES
    answer = json.dumps({"items": [{"id": i, "verdict": "contradicted"} for i in ids]})
    assert len(answer) / cost.ASSUMPTIONS["chars_per_token"]["high"] < cost.CHECK_MAX_TOKENS / 2


def test_no_removal_can_be_read_from_a_gist():
    d = _draft()
    for at in ("gist:1", "gist:[1]", "sources[0].gist"):
        e = {"at": at, "rule": "gist", "detail": "x"}
        assert D.remove(d, [e]) == (d, []) and not M._removable(e)
    assert M.stripped_errors(d, ["$.sources[0].gist: 250 characters, more than 200"]) == ([], None)


def test_the_checks_removals_name_sentences_only():
    d, info = _wide(3)
    for reply in (check_reply({}), check_reply({"gist:1": "contradicted"})):
        got = K.run(None, d, info, lambda client, body, r=reply: r, lambda m: None)
        assert set(got["gists"].values()) == {"check"} and got["errors"]
        assert not [x for x in got["errors"] + got["counts"] if "gist" in x["at"]]


def test_a_failed_check_call_prints_no_gist_and_no_edition(tmp_path):
    out, r, _, said = _run(tmp_path, _draft(), check=check_reply({}))
    assert out["action"] == "code" and r["sources"] == []
    assert _steps(said, "gists")[0]["check"] == 2


def test_with_no_page_text_shown_the_sources_are_refused_as_before():
    ctx = {"shown": [], "pages": {URL: read.Copy(passages.Page(MENU + FED), True)}}
    assert D.gist_problems(_draft(), ctx) == {}           # nothing to compare with: draft.validate refuses them all


def test_the_contract_takes_a_null_gist_and_nothing_else_empty(tmp_path):
    _, r, *_ = _run(tmp_path, _draft(), check=check_reply(SUPPORTED))
    assert _gists(r) == [None, None] and C.check(r) == []
    for bad in ("", 0, False, []):
        r["sources"][0]["gist"] = bad
        assert C.check(r) == ["source 0: gist missing"] or C.check(r) == ["source 1: gist missing"]
    del r["sources"][0]["gist"]
    assert any("gist missing" in x for x in C.check(r))
    r["sources"][0].update(gist=None, title=None)
    assert any("title missing" in x for x in C.check(r))


def test_the_check_is_told_what_a_gist_is():
    assert "An id beginning gist: is" in K.SYSTEM and "as strongly and no more" in K.SYSTEM
    assert "A hope or a forecast told as a fact is not supported" in K.SYSTEM
