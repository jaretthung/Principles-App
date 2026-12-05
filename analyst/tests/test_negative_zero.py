"""No negative zero is written, and a re-saved day that is the same pack by value keeps its stored hash.

clean() turns -0.0 into 0.0 for everything a pack or board writes. A day saved before that, whose stored text had a
-0.0 (Postgres jsonb holds 0.0 for it), keeps its stored hash and brief when it is saved again: one hash per day,
read back by every later step (the planner's ruling A, 2026-12-03, with the reviewer's corrections).
"""

import json
import math
from pathlib import Path

import numpy as np
import pytest
from test_nightly import _client, _never

from mca import store as st
from mca.brief import nightly, pack_hash
from mca.pipeline import run_day
from mca.stats.types import clean

FIXTURES = Path(__file__).resolve().parents[2] / "web" / "fixtures"


def _negative_zeros(obj, path=()):
    """Every path to a float that is zero with a negative sign (parsed values, not text)."""
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield from _negative_zeros(v, (*path, k))
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from _negative_zeros(v, (*path, i))
    elif isinstance(obj, float) and obj == 0 and math.copysign(1.0, obj) < 0:
        yield path


def _zero_path(obj, path=()):
    """The first path to a float 0.0 in obj (a place an older save could have held -0.0), or None."""
    if isinstance(obj, dict):
        items = obj.items()
    elif isinstance(obj, list):
        items = enumerate(obj)
    else:
        return path if isinstance(obj, float) and obj == 0 else None
    for k, v in items:
        got = _zero_path(v, (*path, k))
        if got is not None:
            return got
    return None


def _set(obj, path, value):
    for k in path[:-1]:
        obj = obj[k]
    obj[path[-1]] = value


# ---------------------------------------------------------------- clean


def test_clean_writes_no_negative_zero_and_leaves_everything_else_as_it_was():
    out = clean({"a": -0.0, "b": [-0.0, {"c": np.float64(-0.0)}], "d": np.float32(-0.0)})
    assert not list(_negative_zeros(out)) and out == {"a": 0.0, "b": [0.0, {"c": 0.0}], "d": 0.0}
    assert type(out["a"]) is float and type(out["b"][1]["c"]) is float
    assert clean(0.0) == 0.0 and math.copysign(1.0, clean(0.0)) == 1.0
    assert clean(1e-300) == 1e-300 and clean(-1e-300) == -1e-300 and clean(-0.05) == -0.05
    assert clean(float("nan")) is None and clean(float("inf")) is None and clean(np.float64("-inf")) is None
    # ints and bools are untouched: bool is an int subclass and never reaches the float branch
    assert clean(True) is True and clean(np.bool_(False)) is False and clean(0) == 0 and type(clean(0)) is int
    assert type(clean(np.int64(-3))) is int and clean(None) is None and clean("-0.0") == "-0.0"


def test_a_pack_with_a_negative_zero_is_saved_and_hashed_with_zero(panel, plants):
    res = run_day(panel, plants.chip_crash)
    pack = res.data_pack()
    path = _zero_path(pack)
    assert path is not None, "the chip-crash pack should hold a 0.0 somewhere"
    raw = json.loads(json.dumps(pack))
    _set(raw, path, -0.0)
    again = clean(raw)
    assert not list(_negative_zeros(again)) and pack_hash(again) == pack_hash(pack)
    assert pack_hash(raw) != pack_hash(pack)    # the text an older save hashed differs


def test_save_board_stores_no_negative_zero_in_either_store(tmp_path, pg_url):
    row = {"date": "2026-12-03", "pack_hash": "sha256:" + "b" * 64, "version": "library/2",
           "board": {"entries": [{"value": -0.0, "history": [1.0, -0.0]}]}}
    for s in (st.CacheStore(tmp_path), st.PgStore(pg_url)):
        if isinstance(s, st.PgStore):   # a board needs its day's briefs row (library_board.date references it)
            with s.conn.cursor() as cur:
                cur.execute("insert into briefs (date, data_pack, text_plain) values (%s, '{}', '')", (row["date"],))
            s.conn.commit()
        assert s.save_board("library_board", row)
        got = s.stored_board("library_board", "2026-12-03", row["pack_hash"])
        assert not list(_negative_zeros(got["board"])) and got["board"]["entries"][0]["history"] == [1.0, 0.0]
        if isinstance(s, st.PgStore):
            with s.conn.cursor() as cur:
                cur.execute("select board::text from library_board")
                assert "-0" not in cur.fetchone()[0]
            s.close()


# ---------------------------------------------------------------- one value-equality, as jsonb decides it

PAIRS = [   # (a, b): text as an older save or another writer could have written it
    ('{"a": 1, "b": 2}', '{"b": 2, "a": 1}'),
    ('{"a": 1}', '{"a": 1.0}'),
    ('{"a": -0.0}', '{"a": 0.0}'),
    ('{"a": -0.0}', '{"a": 0}'),
    ('{"a": 1e2}', '{"a": 100}'),
    ('{"a": 1e-05}', '{"a": 0.00001}'),
    ('{"a": 1.50}', '{"a": 1.5}'),
    ('{"a": "\\u00e9"}', '{"a": "é"}'),
    ('{"a": 1, "a": 2}', '{"a": 2}'),
    ('{"a": true}', '{"a": 1}'),
    ('{"a": false}', '{"a": 0}'),
    ('{"a": null}', '{}'),
    ('{"a": 0.30000000000000004}', '{"a": 0.3}'),
    ('[1, 2]', '[2, 1]'),
    ('{"a": "x"}', '{"a": "y"}'),
    ('{"a": 1}', '{"a": 1, "b": null}'),
    ('{"a": [1]}', '{"a": 1}'),
    ('{"a": "1"}', '{"a": 1}'),
]


def test_same_pack_answers_as_postgres_jsonb_equality(pg_url):
    import psycopg

    with psycopg.connect(pg_url) as c:
        for a, b in PAIRS:
            want = c.execute("select %s::jsonb = %s::jsonb", (a, b)).fetchone()[0]
            assert st.same_pack(json.loads(a), json.loads(b)) is want, (a, b, want)
            assert st.same_pack(json.loads(b), json.loads(a)) is want, (b, a, want)


# ---------------------------------------------------------------- a re-saved day keeps its hash and brief


def _complete(res):
    res.completeness = {"complete": True, "reasons": []}
    return res


def _older(res):
    """The day's pack as an older save held it: one 0.0 written as -0.0, and that text's hash."""
    old = json.loads(json.dumps(res.data_pack()))
    path = _zero_path(old)
    assert path is not None
    _set(old, path, -0.0)
    return old, pack_hash(old)


def test_a_value_equal_resave_keeps_the_stored_hash_and_the_brief_on_the_cache_store(tmp_path, panel, plants):
    res = _complete(run_day(panel, plants.chip_crash))
    s = st.CacheStore(tmp_path)
    day = str(res.date.date())
    s.save_day(res, "report")
    old, old_h = _older(res)
    out = tmp_path / "results"
    (out / f"{day}.json").write_text(json.dumps(old, indent=1))      # the -0.0 text an older clean wrote
    (out / f"{day}.pack_hash").write_text(old_h + "\n")
    stored = (out / f"{day}.json").read_bytes()
    assert nightly.run(s, day, lambda: _client(s.load_pack(day)), now="2026-12-02T23:30:00Z")["action"] == "model"
    assert s.brief_state(day)["rendered"]
    assert s.save_day(_complete(run_day(panel, plants.chip_crash)), "report") == (old_h, True)
    assert (out / f"{day}.json").read_bytes() == stored and s.stored_pack_hash(day) == old_h
    assert s.brief_state(day)["rendered"]
    assert nightly.run(s, day, _never, now="2026-12-03T00:20:00Z")["action"] == "kept"   # no paid call
    assert s.save_board("library_board", {"date": day, "pack_hash": s.stored_pack_hash(day), "version": "v",
                                          "board": {}})
    assert s.stored_board("library_board", day)["pack_hash"] == old_h


CHANGES = ["number", "string", "added key"]


def _changed_on_disk(tmp_path, day, change, complete):
    """The stored pack with one real difference from tonight's (and, unless `complete`, stored incomplete)."""
    stored = json.loads((tmp_path / "results" / f"{day}.json").read_text())
    if change == "number":
        stored["glance"][0]["return"] += 0.001
    elif change == "string":
        stored["chance"]["headline"] += " (older)"
    else:
        stored["probe"] = None
    stored["completeness"]["complete"] = complete
    (tmp_path / "results" / f"{day}.json").write_text(json.dumps(stored, indent=1))
    (tmp_path / "results" / f"{day}.pack_hash").write_text(pack_hash(stored) + "\n")
    return stored


@pytest.mark.parametrize("change", CHANGES)
def test_a_real_difference_on_a_day_stored_incomplete_replaces_the_pack_and_hash_and_withholds_the_brief_on_the_cache_store(
        tmp_path, panel, plants, change):
    """Since plan 2 (the planner, 2026-12-05) a stored pack is replaced only on a day stored incomplete."""
    res = _complete(run_day(panel, plants.chip_crash))
    s = st.CacheStore(tmp_path)
    day = str(res.date.date())
    first, _ = s.save_day(res, "report")
    _changed_on_disk(tmp_path, day, change, complete=False)
    # A day stored incomplete gets the code brief, kept like any other.
    assert nightly.run(s, day, lambda: _client(s.load_pack(day)), now="2026-12-02T23:30:00Z")["action"] == "code"
    assert s.brief_state(day)["rendered"]
    assert s.save_day(_complete(run_day(panel, plants.chip_crash)), "report") == (first, False)
    assert s.stored_pack_hash(day) == first and not s.brief_state(day)["rendered"]


@pytest.mark.parametrize("change", CHANGES)
def test_a_real_difference_on_a_day_stored_complete_is_refused_and_nothing_is_written_on_the_cache_store(
        tmp_path, panel, plants, change):
    """Plan 2 (the planner, 2026-12-05): the pack, its hash, the brief and the report are as stored."""
    res = _complete(run_day(panel, plants.chip_crash))
    s = st.CacheStore(tmp_path)
    day = str(res.date.date())
    s.save_day(res, "report")
    stored = _changed_on_disk(tmp_path, day, change, complete=True)
    assert nightly.run(s, day, lambda: _client(s.load_pack(day)), now="2026-12-02T23:30:00Z")["action"] == "model"
    out = tmp_path / "results"
    before = {p.name: p.read_bytes() for p in out.iterdir()}
    brief = s.brief_state(day)
    with pytest.raises(st.ResaveRefused) as err:
        s.save_day(_complete(run_day(panel, plants.chip_crash)), "tonight's report")
    assert str(err.value).startswith(f"{day}: refused: the day is stored complete and this run's pack differs from "
                                     f"the stored one in 1 place; nothing was written")
    assert {p.name: p.read_bytes() for p in out.iterdir()} == before
    assert s.brief_state(day) == brief and s.stored_pack_hash(day) == pack_hash(stored)
    # A real difference is never worded as last digits; it says which input kind it traces to, from the pack itself.
    assert not err.value.last_digit and "last-digit" not in str(err.value)
    traced = {"number": f"prices for {stored['glance'][0]['ticker']}", "string": "derived figures only (chance)",
              "added key": "derived figures only (probe)"}[change]
    assert f"As far as the pack can tell, the differences trace to: {traced}. What differs: " in str(err.value)


def test_the_refusal_traces_each_difference_to_an_input_kind_from_the_pack():
    a = {"glance": [{"ticker": "SPY", "return": 0.01}], "macro_glance": {"y10": 4.1, "y10_change_bp": 2.0},
         "events_today": [{"ticker": "NVDA", "event_key": "EARN"}], "chance": {"flags": 2},
         "cards": [{"subject": "XLE"}, {"check": "streak", "subject": "JNJ:200d", "z": 2.0}]}
    b = {"glance": [{"ticker": "SPY", "return": 0.02}], "macro_glance": {"y10": 4.2, "y10_change_bp": 3.0},
         "events_today": [{"ticker": "NVDA", "event_key": "EARN2"}], "chance": {"flags": 3},
         "cards": [{"subject": "XLK"}, {"check": "streak", "subject": "JNJ:200d", "z": 2.5}]}
    # A card's subject (a pair, a moving average, a market measure) is never called a price (the planner).
    assert st.input_kinds(a, b, st.pack_differences(a, b)) == [
        "prices for SPY", "a card for XLE", "the streak card for JNJ:200d", "macro series (y10)", "the event calendar",
        "derived figures only (chance)"]
    said = st.refusal("2026-12-04", a, b)
    assert ("as stored). As far as the pack can tell, the differences trace to: prices for SPY; a card for XLE; the "
            "streak card for JNJ:200d; macro series (y10); the event calendar; derived figures only (chance). "
            "What differs: ") in said
    assert "trace to" not in st.refusal("2026-12-04", {"x": 1.0}, {"x": 1.0 + 1e-15})   # last digits: not traced


def test_the_refusal_words_last_digit_differences_and_only_those():
    a = {"x": [1.0, 2.0], "s": "a", "z": 0.0034723423346434412}
    near = {"x": [1.0, 2.0000000000001], "s": "a", "z": 0.003472342334643219}
    assert st.last_digits_only(a, near) and not st.last_digits_only(a, {**near, "s": "b"})
    assert not st.last_digits_only(a, {**near, "z": 0.0035}) and not st.last_digits_only(a, {**near, "x": [1.0]})
    assert not st.last_digits_only({"k": True}, {"k": False}) and not st.last_digits_only({"k": 1}, {"j": 1})
    said = st.refusal("2026-12-04", a, near, ["HYG"])
    assert ("nothing was written (the pack, its hash, the brief and the day's other rows are as stored). last-digit "
            "differences only on 2 fields after a later price adjustment on HYG. What differs: x[1]: ") in said
    assert "after a later" not in st.refusal("2026-12-04", a, near)
    assert "last-digit" not in st.refusal("2026-12-04", a, {**near, "z": 0.0035}, ["HYG"])


def _pg_saved_with_brief(pg_url, panel, plants, hash_by_hand=None):
    s = st.PgStore(pg_url)
    res = _complete(run_day(panel, plants.chip_crash))
    day = str(res.date.date())
    s.save_day(res, "report")
    if hash_by_hand is not None:
        with s.conn.cursor() as cur:
            cur.execute("update briefs set pack_hash = %s where date = %s", (hash_by_hand, day))
        s.conn.commit()
    assert nightly.run(s, day, lambda: _client(s.load_pack(day)), now="2026-12-02T23:30:00Z")["action"] == "model"
    return s, res, day


def _row(s, day):
    with s.conn.cursor() as cur:
        cur.execute("select pack_hash, status, rendered is not null, text_final is not null, validator is not null "
                    "from briefs where date = %s", (day,))
        return cur.fetchone()


def test_a_value_equal_resave_keeps_the_stored_hash_and_the_brief_on_postgres(pg_url, panel, plants):
    # The live state of a day saved before: data_pack holds 0.0 (jsonb has no -0.0), its hash is the -0.0 text's.
    res = _complete(run_day(panel, plants.chip_crash))
    old, old_h = _older(res)
    assert old_h != pack_hash(res.data_pack())
    s, res, day = _pg_saved_with_brief(pg_url, panel, plants, hash_by_hand=old_h)
    before = _row(s, day)
    assert before[0] == old_h and before[2:] == (True, True, True)
    assert s.save_day(_complete(run_day(panel, plants.chip_crash)), "report") == (old_h, True)
    assert _row(s, day) == before and s.stored_pack_hash(day) == old_h
    assert nightly.run(s, day, _never, now="2026-12-03T00:20:00Z")["action"] == "kept"   # no paid call
    assert s.save_board("library_board", {"date": day, "pack_hash": s.stored_pack_hash(day), "version": "v",
                                          "board": {}})
    assert s.stored_board("library_board", day)["pack_hash"] == old_h
    s.close()


def test_a_value_equal_resave_with_no_stored_hash_hashes_now_and_keeps_the_brief_as_today(pg_url, panel, plants):
    s, res, day = _pg_saved_with_brief(pg_url, panel, plants)
    with s.conn.cursor() as cur:
        cur.execute("update briefs set pack_hash = null where date = %s", (day,))
    s.conn.commit()
    h, kept = s.save_day(_complete(run_day(panel, plants.chip_crash)), "report")
    assert not kept and h == pack_hash(res.data_pack())
    assert _row(s, day)[0] == h and _row(s, day)[2:] == (True, True, True)   # same by value: the brief stands
    s.close()


def test_the_unhashed_schema_reads_the_pack_only_and_keeps_the_brief_when_the_pack_is_the_same(
        pg_url, panel, plants, monkeypatch):
    s = st.PgStore(pg_url)
    monkeypatch.setattr(s, "has_brief_columns", lambda: False)
    res = _complete(run_day(panel, plants.chip_crash))
    day = str(res.date.date())
    assert s.save_day(res, "report") == (None, False)
    with s.conn.cursor() as cur:
        cur.execute("update briefs set status = 'validated', text_final = 'kept' where date = %s", (day,))
    s.conn.commit()
    assert s.save_day(_complete(run_day(panel, plants.chip_crash)), "report") == (None, False)
    with s.conn.cursor() as cur:
        cur.execute("select status, text_final from briefs where date = %s", (day,))
        assert cur.fetchone() == ("validated", "kept")
        cur.execute("update briefs set data_pack = '{}' where date = %s", (day,))
    s.conn.commit()
    s.save_day(_complete(run_day(panel, plants.chip_crash)), "report")
    with s.conn.cursor() as cur:
        cur.execute("select status, text_final from briefs where date = %s", (day,))
        assert cur.fetchone() == ("stats_only", None)
    s.close()


def _pg_changed(s, day, change, complete):
    path = {"number": "{glance,0,return}", "string": "{chance,headline}", "added key": "{probe}"}[change]
    value = {"number": "0.123", "string": '"older"', "added key": "null"}[change]
    with s.conn.cursor() as cur:
        cur.execute("update briefs set data_pack = jsonb_set(jsonb_set(data_pack, %s, %s::jsonb, true), "
                    "'{completeness,complete}', %s::jsonb), pack_hash = %s where date = %s",
                    (path, value, json.dumps(complete), "sha256:" + "c" * 64, day))
    s.conn.commit()


@pytest.mark.parametrize("change", CHANGES)
def test_a_real_difference_on_a_day_stored_incomplete_replaces_the_hash_and_withholds_the_brief_on_postgres(
        pg_url, panel, plants, change):
    s, res, day = _pg_saved_with_brief(pg_url, panel, plants)
    first = _row(s, day)[0]
    _pg_changed(s, day, change, complete=False)
    assert s.save_day(_complete(run_day(panel, plants.chip_crash)), "report") == (first, False)
    h, status, rendered, text, validator = _row(s, day)
    assert h == first and (rendered, text, validator) == (False, False, False) and status == "drafted"
    s.close()


DAY_TABLES = {"anomalies": "date", "daily_features": "date", "analog_sets": "date", "relationships": "date"}


def _day_rows(s, day):
    """Every row the day's save writes, as text: the briefs row and the derived tables."""
    out = {}
    with s.conn.cursor() as cur:
        cur.execute("select to_jsonb(b)::text from briefs b where date = %s", (day,))
        out["briefs"] = cur.fetchall()
        for t, col in DAY_TABLES.items():
            cur.execute(f"select to_jsonb(x)::text from {t} x where {col} = %s order by 1", (day,))
            out[t] = cur.fetchall()
        cur.execute("select to_jsonb(r)::text from event_reactions r join calendar_events e on e.id = r.event_id "
                    "where e.date = %s order by 1", (day,))
        out["event_reactions"] = cur.fetchall()
    return out


@pytest.mark.parametrize("change", CHANGES)
def test_a_real_difference_on_a_day_stored_complete_is_refused_and_nothing_is_written_on_postgres(
        pg_url, panel, plants, change):
    """Plan 2 (the planner, 2026-12-05): refused before any delete or insert; every table of the day as stored."""
    s, _res, day = _pg_saved_with_brief(pg_url, panel, plants)
    _pg_changed(s, day, change, complete=True)
    before = _day_rows(s, day)
    assert before["briefs"] and before["anomalies"]
    with pytest.raises(st.ResaveRefused, match=f"{day}: refused: the day is stored complete"):
        s.save_day(_complete(run_day(panel, plants.chip_crash)), "report")
    assert _day_rows(s, day) == before
    s.close()


def test_a_resave_that_replaces_the_hash_says_so_in_the_run_log_on_postgres(pg_url, panel, plants):
    """jobs.finish names the old and the new hash when a re-save is not the same by value (the planner,
    2026-12-03): the stored row is Postgres's, as on the live store. Since plan 2 that can only be a day stored
    incomplete."""
    from mca import jobs
    from mca.config import Settings

    s, res, day = _pg_saved_with_brief(pg_url, panel, plants)
    old = "sha256:" + "c" * 64
    with s.conn.cursor() as cur:
        cur.execute("update briefs set data_pack = jsonb_set(jsonb_set(data_pack, '{probe}', 'null'::jsonb, true), "
                    "'{completeness,complete}', 'false'::jsonb), pack_hash = %s where date = %s", (old, day))
    s.conn.commit()
    logs: list[str] = []
    jobs.finish(Settings(eodhd_key="x", fred_key="x", finnhub_key="x"), s, _complete(run_day(panel, plants.chip_crash)),
                panel, log_fn=logs.append)
    now = _row(s, day)[0]          # finish times the cards first: the hash of the pack as finish saved it
    assert now != old and now == s.stored_pack_hash(day)
    assert f"{day}: pack changed by value; stored hash replaced ({old} -> {now}); kept brief cleared" in logs
    logs.clear()
    jobs.finish(Settings(eodhd_key="x", fred_key="x", finnhub_key="x"), s, _complete(run_day(panel, plants.chip_crash)),
                panel, log_fn=logs.append)
    assert f"{day}: pack unchanged by value; stored hash kept ({now})" in logs
    assert not [m for m in logs if "stored hash replaced" in m]
    s.close()


# ---------------------------------------------------------------- the fixtures


# briefs-no-display.json is frozen on purpose (a day stored before display/1, cut once, never regenerated), and
# rendered-briefs-causes.json is built from its pack as it is: both keep the -0.0 a pack stored then held, exactly here.
FROZEN = {name: [("briefs", i, "data_pack", "cards", 3, "past_cases", "items", 1, "window", "benchmark_pct", 14)]
          for name, i in (("briefs-no-display.json", 0), ("rendered-briefs-causes.json", 1))}


def test_no_web_fixture_holds_a_negative_zero_but_the_frozen_older_pack():
    assert list(_negative_zeros({"a": [1.0, -0.0]})) == [("a", 1)]          # the probe finds a planted -0.0
    assert not list(_negative_zeros({"a": -0.05, "b": 0, "c": 0.0}))         # and not -0.05, 0 or 0.0
    assert list(_negative_zeros(json.loads('{"a": -0e0}'))) == [("a",)]
    found = {p.name: list(_negative_zeros(json.loads(p.read_text()))) for p in sorted(FIXTURES.glob("*.json"))}
    assert len(found) > 20 and {k: v for k, v in found.items() if v} == FROZEN


# ---------------------------------------------------------------- a null pack_hash matches nothing


def test_a_send_heads_null_pack_hash_is_never_stored_where_a_reuse_or_paid_check_could_match_it(panel, plants):
    """The head's pack_hash is the stored one, or null for a pack that is not stored (a manual --pack send). It is
    written to the run's report file only: no usage entry, reserved or settled, carries a pack_hash, so two nulls are
    never compared, and the kept/paid decisions read the day's stored hash, never the head (the planner, 2026-12-03)."""
    from mca.brief import send

    pack = run_day(panel, plants.chip_crash).data_pack()
    no_cards = {**pack, "cards": []}
    assert send.run(None, no_cards, pack_hash=None)["pack_hash"] is None
    assert send.run(None, no_cards, pack_hash="sha256:" + "d" * 64)["pack_hash"] == "sha256:" + "d" * 64
    head = {"date": pack["date"], "model": "m", "pack_hash": None, "estimate": {"low": 0.1, "high": 0.2}}
    result = {**head, "sent": False}
    for entry in (nightly.reservation_entry("2026-12-03T23:30:00Z", head, "r1"),
                  nightly.usage_entry("model", "2026-12-03T23:30:00Z", result, run="manual"),
                  nightly.usage_entry("code", "2026-12-03T23:30:00Z", result, reason="guard")):
        assert "pack_hash" not in entry


def test_a_day_with_no_stored_hash_is_refused_before_any_paid_call(tmp_path, panel, plants):
    """The paid/kept decision reads the day's stored hash: with none, nothing is sent and nothing is reused."""
    res = _complete(run_day(panel, plants.chip_crash))
    s = st.CacheStore(tmp_path)
    day = str(res.date.date())
    s.save_day(res, "report")
    (tmp_path / "results" / f"{day}.pack_hash").unlink()
    out = nightly.run(s, day, _never, now="2026-12-02T23:30:00Z")
    assert not out.get("sent") and "no stored pack_hash" in out["note"]
    assert not (s.brief_state(day) or {}).get("rendered")
