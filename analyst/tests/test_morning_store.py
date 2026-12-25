"""The morning's store methods on Postgres, with every migration applied (the pg_url fixture): the lock held by
migration 1600's unique index through PgStore.record_morning_usage, two stores racing for one date, the month's
morning spend in total_month_spend, save_morning against 1600's mirror checks, events_between, and one run end to
end on PgStore with send's FakeClient (no model is called)."""

from __future__ import annotations

import json
import threading
from pathlib import Path

import pandas as pd
import pytest
from mca import store as st
from mca.morning import contract as C
from mca.morning import pack
from mca.morning import render as R
from mca.morning import run as M
from test_morning_run import (
    BASIS,
    DAY,
    NOW,
    SUPPORTED,
    _client,
    _go,
    check_reply,
    draft,
    read_replies,
    write_reply,
)
from test_morning_runlog import check_lock

ROOT = Path(__file__).resolve().parents[2]


def _seed(s: st.PgStore) -> None:
    """The fixture pack for BASIS as a saved-complete briefs row, with its hash (as save_day leaves it)."""
    b = {x["date"]: x for x in json.loads((ROOT / "web" / "fixtures" / "briefs.json").read_text())["briefs"]}[BASIS]
    p = b["data_pack"]
    p["completeness"] = {**(p.get("completeness") or {}), "complete": True}
    with s.conn.cursor() as cur:
        cur.execute("insert into briefs (date, data_pack, text_plain, pack_hash) values (%s, %s::jsonb, '', %s)",
                    (BASIS, json.dumps(p), b["pack_hash"]))
    s.conn.commit()


def _row(day, kind, usd=0.0, rid=None, second=False, at=NOW):
    return {"date": day, "at": at, "kind": kind, "cost_usd": usd, "reservation": rid, "second_paid": second,
            "entry": {"run": "morning"}}


def test_pg_lock_release_retry_second_paid_and_settled_zero(pg_url):
    s = st.PgStore(pg_url)
    t = [NOW + pd.Timedelta(minutes=k) for k in range(8)]   # rows are read in time order
    r0 = s.record_morning_usage(_row(DAY, "reserved", 1.2, at=t[0]))
    with pytest.raises(st.MorningLockHeld):
        s.record_morning_usage(_row(DAY, "reserved", 1.2, at=t[1]))
    s.record_morning_usage(_row(DAY, "reserved", 1.2, second=True, at=t[2]))
    s.record_morning_usage(_row(DAY, "released", 0, r0, at=t[3]))
    r1 = s.record_morning_usage(_row(DAY, "reserved", 1.2, at=t[4]))
    s.record_morning_usage(_row(DAY, "settled", 0, r1, at=t[5]))       # settled at $0: the date stays held
    with pytest.raises(st.MorningLockHeld):
        s.record_morning_usage(_row(DAY, "reserved", 1.2, at=t[6]))
    rows = s.morning_state(DAY)["usage"]
    assert [(x["kind"], x["gen"], x["second_paid"]) for x in rows] == [
        ("reserved", 0, False), ("reserved", 0, True), ("released", 0, False), ("reserved", 1, False),
        ("settled", 1, False)]
    import psycopg

    with pytest.raises(psycopg.errors.UniqueViolation):
        s.record_morning_usage(_row(DAY, "released", 0, r0))            # closed once
    s.close()


def test_pg_the_facts_lines_lock_agrees_with_the_index(pg_url):
    s = st.PgStore(pg_url)
    check_lock(s)
    s.close()


def test_pg_two_stores_race_for_one_date_and_exactly_one_reserves(pg_url):
    stores = [st.PgStore(pg_url), st.PgStore(pg_url)]
    gate, out = threading.Barrier(2), []

    def go(s):
        gate.wait()
        try:
            out.append(s.record_morning_usage(_row(DAY, "reserved", 1.2)))
        except st.MorningLockHeld:
            out.append("held")

    ts = [threading.Thread(target=go, args=(s,)) for s in stores]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert sorted(x == "held" for x in out) == [False, True]
    for s in stores:
        s.close()


def test_pg_morning_spend_is_in_the_month_total(pg_url):
    s = st.PgStore(pg_url)
    base = s.total_month_spend(NOW)
    r = s.record_morning_usage(_row("2024-12-02", "reserved", 1.4))
    s.record_morning_usage(_row("2024-12-02", "settled", 1.1, r))
    s.record_morning_usage(_row("2024-12-03", "reserved", 1.3))       # unclosed: counts at 1.3
    last = pd.Timestamp("2024-11-28T10:00Z")
    r = s.record_morning_usage(_row("2024-11-28", "reserved", 1.4, at=last))
    s.record_morning_usage(_row("2024-11-28", "settled", 1.0, r, at=last))
    assert s.morning_spend(NOW) == pytest.approx(2.4)
    assert s.total_month_spend(NOW) == pytest.approx(base + 2.4)
    s.close()


def test_pg_events_between_reads_the_dates_inclusive(pg_url):
    s = st.PgStore(pg_url)
    ev = pd.DataFrame([{"event_key": k, "name": n, "date": pd.Timestamp(d), "time_et": t, "ticker": None,
                        "actual": None, "expected": None, "prior": None, "unit": None, "source": "fred",
                        "source_url": "https://fred.stlouisfed.org/"}
                       for k, n, d, t in (("CPI", "CPI", "2024-12-04", "08:30"), ("PPI", "PPI", "2024-12-05", "08:30"),
                                          ("JOLTS", "JOLTS", "2024-12-10", "10:00"))])
    s.upsert_events(ev)
    got = s.events_between("2024-12-04", "2024-12-05")
    assert sorted(got["event_key"]) == ["CPI", "PPI"]
    s.close()


def test_pg_a_run_end_to_end_and_its_mirrors(pg_url):
    s = st.PgStore(pg_url)
    _seed(s)
    off = M.run(s, DAY, None, env={"MCA_MORNING": "off"}, now=NOW)
    assert off["action"] == "code" and off["reason"] == "morning_off"
    code_hash = M.render_hash(s.morning_state(DAY)["edition"]["render"])
    out = _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1],
              now=NOW + pd.Timedelta(minutes=1))
    assert out["action"] == "model", out
    state = s.morning_state(DAY)
    assert state["edition"]["written_by"] == "model" and state["edition"]["reason"] is None
    assert C.check(state["edition"]["render"]) == []
    assert [x["kind"] for x in state["usage"]] == ["code", "reserved", "settled"]
    assert state["usage"][1]["entry"]["replaced_render_hash"] == code_hash   # the code edition it replaced
    with s.conn.cursor() as cur:
        cur.execute("select status, written_by, version, basis_date::text, draft is not null from morning_briefs")
        assert cur.fetchall() == [("ok", "model", C.VERSION, BASIS, True)]
    s.conn.rollback()
    assert s.morning_spend(NOW) == pytest.approx(out["spent_usd"])
    s.close()


def test_pg_save_keeps_a_hold_and_a_model_edition_against_codes(pg_url):
    """The upsert's own where clause: code's edition never replaces a model edition, and nothing replaces a held one,
    so a hold placed while a run is in its calls survives the run's save."""
    s = st.PgStore(pg_url)
    _seed(s)
    _go(s, _client(*read_replies(), write_reply(draft()), check_reply(SUPPORTED))[1])
    model = s.morning_state(DAY)["edition"]["render"]
    code = R.code_edition(pack.build(s, DAY, NOW), "guard")
    assert s.save_morning(DAY, code, None, BASIS, None) is False
    assert s.morning_state(DAY)["edition"]["written_by"] == "model"
    assert s.save_morning(DAY, model, None, BASIS, None) is True            # model over model: --force's case
    assert s.withhold_morning("2026-12-24") is False                        # another date: nothing is stored
    with s.conn.cursor() as cur:
        cur.execute("select to_jsonb(m) from morning_briefs m")
        before = cur.fetchone()[0]
        assert s.withhold_morning(DAY) is True and s.withhold_morning(DAY) is False
        cur.execute("select to_jsonb(m) from morning_briefs m")
        after = cur.fetchone()[0]
    assert after == {**before, "status": "withheld", "render": {**before["render"], "status": "withheld"}}
    assert s.save_morning(DAY, model, None, BASIS, None) is False
    ed = s.morning_state(DAY)["edition"]
    assert ed["status"] == "withheld" and ed["render"]["status"] == "withheld" and ed["written_by"] == "model"
    # The owner's way back, as the README gives it.
    readme = " ".join((ROOT / "README.md").read_text().split())
    sql = readme[readme.index("update morning_briefs set status = 'ok'"):].partition(";")[0]
    with s.conn.cursor() as cur:
        cur.execute(sql.replace("'...'", "%s"), (DAY,))
    s.conn.commit()
    assert s.morning_state(DAY)["edition"] == {**ed, "status": "ok", "render": model}
    s.close()
