"""Migration 1700 (the owner's chat and quiz): every spend rule holds in the database (a race included), an open
quiz closes chat, a quiz row and a grade are written once, a memory is the owner's own words or a kept clean lesson,
no one but the owner reads or writes any of it, and month_spend_usd() in SQL equals store.total_month_spend."""

import datetime as dt
import json
import threading
import time
import uuid
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from test_demo_access import _as

from mca.brief import cost

FIXTURES = Path(__file__).resolve().parents[2] / "web" / "fixtures"
CHAT = json.loads((FIXTURES / "chat.json").read_text())
SPANS = json.loads((FIXTURES / "span-vectors.json").read_text())
PRICES = json.loads((FIXTURES / "prices.json").read_text())
NY = ZoneInfo("America/New_York")
UTC = dt.UTC
MARKS = ("mechanism", "direction", "evidence", "alternative", "calibration")
NR = "'" + json.dumps(dict.fromkeys(MARKS)) + "'::jsonb"            # p_reasons with no reason given


def _fn(c, call: str, *args):
    """One function call's jsonb answer; `call` names the function and casts its arguments."""
    return c.execute(f"select public.{call}", args).fetchone()[0]


def _owner(c):
    """Back to the table owner (the job's role and the by-hand role), out of any browser role."""
    c.execute("reset role")


def _next_ny_midnight(day: dt.date) -> dt.datetime:
    return dt.datetime.combine(day + dt.timedelta(days=1), dt.time(), NY).astimezone(UTC)


def _ts(v) -> dt.datetime:
    return dt.datetime.fromisoformat(v)


@pytest.fixture()
def accounts(pg_url):
    """test_demo_access's three signed-in accounts (owner, invited viewer, uninvited) and an owner thread."""
    import psycopg

    a = {k: str(uuid.uuid4()) for k in ("owner", "viewer", "other")}
    c = psycopg.connect(pg_url, autocommit=True)
    c.execute("insert into app_owner (user_id) values (%s)", (a["owner"],))
    c.execute("insert into app_viewers (email, note) values ('viewer@school.example', 'test')")
    for uid, email in ((a["owner"], "owner@home.example"), (a["viewer"], "viewer@school.example"),
                       (a["other"], "other@school.example")):
        c.execute("insert into auth.users (id, email, email_confirmed_at) values (%s, %s, now())", (uid, email))
    _as(c, a["owner"])
    a["thread"] = str(c.execute("insert into chat_threads (title) values ('Why did yields jump?') returning id")
                      .fetchone()[0])
    yield c, a
    c.close()


def _reserve(c, thread, est, purpose="chat", item=None):
    return _fn(c, "chat_reserve(%s::uuid, %s::numeric, %s, %s::uuid)", thread, str(est), purpose, item)


def _settle(c, rid, cost_usd=0.3, model=cost.CHAT_MODEL, opened=True, rnd=1):
    return _fn(c, "chat_settle(%s::uuid, %s, %s::numeric, %s, 1000, 500, 0, 1000, %s)", rid, opened,
               None if cost_usd is None else str(cost_usd), model, rnd)


def _day_spend(c) -> float:
    return _fn(c, "chat_spend()")["day_usd"]


def _seed_usage(c, owner, at, kind, cost_usd, reservation=None, purpose=None, rnd=None):
    """A chat_usage row as the table owner writes it, `at` set directly; its id."""
    settled = kind == "settled"
    return str(c.execute(
        "insert into chat_usage (user_id, at, kind, purpose, reservation, cost_usd, model, input_tokens, "
        "output_tokens, cache_read_tokens, cache_write_tokens, round) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, "
        "%s, %s, %s) returning id",
        (owner, at, kind, purpose if kind == "reserved" else None, reservation, cost_usd,
         cost.CHAT_MODEL if settled else None, *([1, 1, 0, 1] if settled else [None] * 4),
         (rnd or 1) if settled else None)).fetchone()[0])


# ------------------------------------------------------------------ the numbers, in one place
def test_chat_constants_equal_prices_json_and_cost_py(accounts):
    c, a = accounts
    _owner(c)
    k = c.execute("select public.chat_constants()").fetchone()[0]
    chat, model = PRICES["chat"], cost.CHAT_MODEL
    assert k["model"] == chat["model"] == model
    assert k["prices"] == {**PRICES["per_million_tokens"][model], "cache_write_x": PRICES["cache_write_x"]}
    assert k["prices"] == {"input": cost.PRICES[model]["input"], "output": cost.PRICES[model]["output"],
                           "cache_read": cost.PRICES[model]["cache_read"], "cache_write_x": cost.CACHE_WRITE}
    assert k["prices_read"] == PRICES["prices_read"]
    for key, py in (("call_max_usd", cost.CHAT_CALL_MAX_USD), ("day_usd", cost.CHAT_DAY_USD),
                    ("month_usd", cost.CHAT_MONTH_USD), ("max_rounds", cost.CHAT_MAX_ROUNDS),
                    ("max_tokens", cost.CHAT_MAX_TOKENS), ("max_input_tokens", cost.CHAT_MAX_INPUT_TOKENS),
                    ("quiz_busy_seconds", cost.CHAT_QUIZ_BUSY_SECONDS)):
        assert k[key] == chat[key] == py, key
    assert k["month_guard_usd"] == PRICES["month_guard_usd"] == cost.MONTHLY_GUARD_USD
    assert k["day_zone"] == chat["day_zone"] == "America/New_York" and k["month_zone"] == chat["month_zone"] == "UTC"
    assert k["advisory_key"] == cost.CHAT_ADVISORY_KEY
    # The dearest request the route may send fits the ceiling the database holds.
    assert cost.chat_request_high(k["max_input_tokens"]) == pytest.approx(chat["request_high_at_max_input_usd"])
    assert cost.chat_request_high(k["max_input_tokens"]) <= k["call_max_usd"]
    _as(c, a["owner"])
    assert _fn(c, "chat_limits()") == CHAT["limits"] == {"ok": True, **{x: v for x, v in k.items()
                                                                       if x != "advisory_key"}}


# ------------------------------------------------------------------ spend
def test_a_reservation_counts_until_settled_or_released_and_never_clamps(accounts):
    c, a = accounts
    t = a["thread"]
    assert _day_spend(c) == 0
    r = _reserve(c, t, 0.455)
    assert r["ok"] and r["remaining_day_usd"] == pytest.approx(2.0 - 0.455)
    assert _day_spend(c) == pytest.approx(0.455)                   # A4: opened, never settled: open at its estimate
    assert _settle(c, r["reservation"], 0.40) == {"ok": True, "kind": "settled", "over_estimate": False}
    assert _day_spend(c) == pytest.approx(0.40)
    assert _settle(c, r["reservation"], 0.40) == {"ok": False, "reason": "already_closed"}
    # A released request frees its estimate; a $0 settle counts $0.
    r2 = _reserve(c, t, 0.5)["reservation"]
    assert _settle(c, r2, None, opened=False) == {"ok": True, "kind": "released", "over_estimate": False}
    r3 = _reserve(c, t, 0.5)["reservation"]
    assert _settle(c, r3, 0) == {"ok": True, "kind": "settled", "over_estimate": False}
    assert _day_spend(c) == pytest.approx(0.40)
    # A5: a turn's rounds 1 and 2 settled, round 3 opened and never finished.
    rounds = [_reserve(c, t, 0.3)["reservation"] for _ in range(3)]
    _settle(c, rounds[0], 0.1, rnd=1)
    _settle(c, rounds[1], 0.2, rnd=2)
    assert _day_spend(c) == pytest.approx(0.40 + 0.1 + 0.2 + 0.3)
    # Over the ceiling is refused, never clamped; the ceiling itself is allowed.
    assert _reserve(c, t, 0.500001) == {"ok": False, "reason": "over_call_max", "resets_at": None}
    for bad in (0, -0.1, "NaN", "Infinity"):
        assert _reserve(c, t, bad) == {"ok": False, "reason": "bad_args"}
    assert _reserve(c, t, 0.5)["ok"]
    # A settle above its estimate is stored at its cost and says so.
    r4 = _reserve(c, t, 0.01)["reservation"]
    assert _settle(c, r4, 0.02) == {"ok": True, "kind": "settled", "over_estimate": True}
    # A settle on an unpriced model is refused and the reservation stays open at its estimate.
    r5 = _reserve(c, t, 0.05)["reservation"]
    before = _day_spend(c)
    assert _settle(c, r5, 0.01, model="claude-opus-5-5") == {"ok": False, "reason": "model_not_priced"}
    assert _day_spend(c) == pytest.approx(before)
    assert _settle(c, r5, 0.01)["ok"] and _day_spend(c) == pytest.approx(before - 0.04)
    assert _settle(c, r5, 0.01, opened=False) == {"ok": False, "reason": "already_closed"}
    assert _settle(c, str(uuid.uuid4())) == {"ok": False, "reason": "unknown_reservation"}
    r6 = _reserve(c, t, 0.05)["reservation"]
    assert _settle(c, r6, 0.01, opened=False) == {"ok": False, "reason": "bad_args"}   # a release costs nothing
    assert _settle(c, r6, 0.01, rnd=7) == {"ok": False, "reason": "bad_args"}
    assert _reserve(c, str(uuid.uuid4()), 0.1) == {"ok": False, "reason": "unknown_thread"}
    assert _reserve(c, t, 0.1, purpose="other") == {"ok": False, "reason": "bad_args"}
    _owner(c)
    kinds = c.execute("select kind, count(*) from chat_usage group by kind order by kind").fetchall()
    assert kinds == [("released", 1), ("reserved", 10), ("settled", 6)]


def test_each_cap_refuses_with_the_time_it_resets(accounts):
    c, a = accounts
    t = a["thread"]
    _owner(c)
    now = c.execute("select now()").fetchone()[0]
    ny_day = now.astimezone(NY).date()
    d0, d1 = _next_ny_midnight(ny_day - dt.timedelta(days=1)), _next_ny_midnight(ny_day)
    m0 = now.astimezone(UTC).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    m1 = (m0 + dt.timedelta(days=32)).replace(day=1)
    # Day cap: $1.80 today, an estimate of $0.25.
    for _ in range(4):
        _seed_usage(c, a["owner"], now, "reserved", 0.45, purpose="chat")
    _as(c, a["owner"])
    got = _reserve(c, t, 0.25)
    assert (got["ok"], got["reason"], _ts(got["resets_at"])) == (False, "day_cap", d1)
    assert _reserve(c, t, 0.2)["ok"]                                    # exactly at the cap is allowed
    assert _reserve(c, t, 0.000001) == {"ok": False, "reason": "day_cap", "resets_at": got["resets_at"]}
    # Month cap: chat spend this UTC month outside today's New York day (one of the two sides always exists).
    _owner(c)
    elsewhere = m0 if d0 > m0 else d1
    assert m0 <= elsewhere < m1 and not d0 <= elsewhere < d1
    for _ in range(40):
        _seed_usage(c, a["owner"], elsewhere, "reserved", 0.5, purpose="chat")   # $20.00 + today's $2.00
    _as(c, a["owner"])
    spend = _fn(c, "chat_spend()")
    assert spend["month_usd"] == pytest.approx(22.0) and _ts(spend["month_resets_at"]) == m1
    assert _ts(spend["day_resets_at"]) == d1
    # The day cap is checked first; with today's spend released by hand the month cap answers.
    _owner(c)
    for (rid,) in c.execute("select id from chat_usage u where kind = 'reserved' and at >= %s and at < %s "
                            "and not exists (select 1 from chat_usage x where x.reservation = u.id)",
                            (d0, d1)).fetchall():
        c.execute("insert into chat_usage (user_id, kind, reservation, cost_usd) values (%s, 'released', %s, 0)",
                  (a["owner"], rid))
    _as(c, a["owner"])
    got = _reserve(c, t, 0.1)
    assert (got["ok"], got["reason"], _ts(got["resets_at"])) == (False, "month_cap", m1)


def test_the_shared_month_guard_counts_every_writer(accounts):
    c, a = accounts
    _owner(c)
    now = c.execute("select now()").fetchone()[0]
    m1 = (now.astimezone(UTC).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
          + dt.timedelta(days=32)).replace(day=1)
    # $89.80 of morning editions this month: past the guard with a $0.25 chat estimate, inside it with $0.20.
    for i in range(2):
        c.execute("insert into morning_usage (date, kind, gen, cost_usd, entry, at) "
                  "values (%s, 'reserved', 0, %s, '{}', %s)", (f"2024-12-0{i + 1}", 44.9, now))
    _as(c, a["owner"])
    assert _fn(c, "chat_spend()")["guard_month_usd"] == pytest.approx(89.8)
    got = _reserve(c, a["thread"], 0.25)
    assert (got["ok"], got["reason"], _ts(got["resets_at"])) == (False, "month_guard", m1)
    ok = _reserve(c, a["thread"], 0.2)
    assert ok["ok"] and ok["remaining_month_usd"] == pytest.approx(0.0)


def test_two_reservations_that_cannot_both_fit_race_and_one_wins(accounts, pg_url):
    import psycopg

    c, a = accounts
    _owner(c)
    for _ in range(4):
        _seed_usage(c, a["owner"], c.execute("select now()").fetchone()[0], "reserved", 0.4, purpose="chat")
    conns = [psycopg.connect(pg_url, autocommit=True) for _ in range(2)]
    for x in conns:
        _as(x, a["owner"])
    gate = psycopg.connect(pg_url)                    # holds the lock so both calls queue behind it
    gate.execute("select pg_advisory_xact_lock(%s)", (cost.CHAT_ADVISORY_KEY,))
    out = [None, None]

    def go(i):
        out[i] = _reserve(conns[i], a["thread"], 0.3)

    threads = [threading.Thread(target=go, args=(i,)) for i in range(2)]
    for th in threads:
        th.start()
    for _ in range(200):
        waiting = c.execute("select count(*) from pg_locks where locktype = 'advisory' and not granted").fetchone()[0]
        if waiting == 2:
            break
        time.sleep(0.05)
    assert waiting == 2
    gate.commit()
    for th in threads:
        th.join(10)
    for x in [*conns, gate]:
        x.close()
    assert sorted((r["ok"], r.get("reason")) for r in out) == [(False, "day_cap"), (True, None)]
    assert c.execute("select count(*) from chat_usage").fetchone() == (5,)


@pytest.mark.parametrize("case", CHAT["spend"]["cases"], ids=lambda k: k["name"])
def test_chat_json_spend_cases_answer_as_chat_reserve_does(accounts, case):
    """The fixture's rows, moved to today's New York day, give chat_reserve the fixture's answer."""
    c, a = accounts
    _owner(c)
    fixture_day = dt.date.fromisoformat(CHAT["spend"]["day"])
    today = c.execute("select now()").fetchone()[0].astimezone(NY).date()
    shift = today - fixture_day
    ids = {}
    for r in case["rows"]:
        at = (_ts(r["at"]).astimezone(NY).replace(tzinfo=None) + shift)
        at = at.replace(tzinfo=NY)                    # the same wall-clock time, today, in New York
        ids[r["id"]] = _seed_usage(c, a["owner"], at, r["kind"], r["cost_usd"],
                                   reservation=ids.get(r["reservation"]), purpose=r.get("purpose"),
                                   rnd=r.get("round"))
    _as(c, a["owner"])
    assert _day_spend(c) == pytest.approx(case["day_usd"])
    got = _reserve(c, a["thread"], case["estimate_usd"])
    want = case["reserve"]
    assert got["ok"] == want["ok"]
    if want["ok"]:
        assert got["remaining_day_usd"] == pytest.approx(want["remaining_day_usd"])
    else:
        assert got["reason"] == want["reason"]
        if want["resets_at"] is None:
            assert got["resets_at"] is None
        else:   # the fixture's reset is the next New York midnight after its day; so is today's
            assert _ts(want["resets_at"]) == _next_ny_midnight(fixture_day)
            assert _ts(got["resets_at"]) == _next_ny_midnight(today)


# ------------------------------------------------------------------ the quiz
def _ask(c, key="fomc-2024-12-18", kind="event", day="2024-12-18", facts=None, reasoning_only=None, title=None):
    return _fn(c, "quiz_ask(%s, %s, %s::date, %s, %s, %s, %s::jsonb)", kind, key, day, f"What will {key} do?",
               f"Quiz: {key}" if title is None else title,
               kind == "view" if reasoning_only is None else reasoning_only,
               json.dumps(facts) if facts is not None else None)


def test_an_open_quiz_closes_chat_until_it_is_answered_or_skipped(accounts):
    c, a = accounts
    t = a["thread"]
    assert _fn(c, "chat_open_quiz()") == {"ok": True, "open": False}
    q = _ask(c, facts={"date": "2024-12-18"})
    assert q["ok"] and _fn(c, "chat_open_quiz()")["item"] == q["item"]
    assert _reserve(c, t, 0.1) == {"ok": False, "reason": "quiz_open", "resets_at": None}
    assert _ask(c, key="cpi-2024-12-11") == {"ok": False, "reason": "quiz_open"}
    assert _reserve(c, q["thread"], 0.1, "grade", q["item"]) == {"ok": False, "reason": "not_gradable"}
    title = c.execute("select title from chat_threads where id = %s", (q["thread"],)).fetchone()[0]
    assert title == "Quiz: fomc-2024-12-18"
    # Skipped: chat reopens; the subject is never asked again; a skipped item takes no answer.
    assert _fn(c, "quiz_skip(%s::uuid)", q["item"])["ok"]
    assert _fn(c, "quiz_skip(%s::uuid)", q["item"]) == {"ok": False, "reason": "already_skipped"}
    assert _reserve(c, t, 0.1)["ok"]
    assert _fn(c, "quiz_answer(%s::uuid, 'Rates hold.', 50)", q["item"]) == {"ok": False, "reason": "skipped"}
    # chat_busy: the 'chat' reservation above is seconds old and open.
    assert _ask(c, key="fomc-2024-12-18") == {"ok": False, "reason": "chat_busy"}
    _owner(c)
    c.execute("insert into chat_usage (user_id, kind, reservation, cost_usd) select user_id, 'released', id, 0 "
              "from chat_usage where kind = 'reserved'")
    _as(c, a["owner"])
    assert _ask(c, key="fomc-2024-12-18") == {"ok": False, "reason": "already_asked"}
    # Answered: chat reopens; a grade is reserved, then written once.
    q2 = _ask(c, key="cpi-2024-12-11", day="2024-12-11")
    ans = _fn(c, "quiz_answer(%s::uuid, 'Core runs hot.', 70)", q2["item"])
    assert ans["ok"] and _fn(c, "chat_open_quiz()") == {"ok": True, "open": False}
    assert _fn(c, "quiz_answer(%s::uuid, 'Again.', 70)", q2["item"]) == {"ok": False, "reason": "already_answered"}
    assert _fn(c, "quiz_skip(%s::uuid)", q2["item"]) == {"ok": False, "reason": "already_answered"}
    assert _reserve(c, t, 0.1, "grade", q2["item"]) == {"ok": False, "reason": "not_gradable"}   # not its thread
    assert _reserve(c, q2["thread"], 0.1, "grade")["reason"] == "bad_args"
    assert _reserve(c, q2["thread"], 0.1, "grade", q2["item"])["ok"]
    grade = f"quiz_grade(%s::uuid, 2, 1, 1, 0, 2, {NR}, %s, %s, %s)"
    g = _fn(c, grade, ans["answer"], "Name the release before the cause.", True, cost.CHAT_MODEL)
    assert g["ok"] and g["keepable"] is True
    assert _fn(c, grade, ans["answer"], None, False, cost.CHAT_MODEL) == {"ok": False, "reason": "already_graded"}
    assert _reserve(c, q2["thread"], 0.1, "grade", q2["item"]) == {"ok": False, "reason": "not_gradable"}
    # K1: a grade for an item skipped by hand after its answer is refused.
    q3 = _ask(c, key="2024-12-03", kind="day", day="2024-12-03")
    a3 = _fn(c, "quiz_answer(%s::uuid, 'Yields.', 40)", q3["item"])
    _owner(c)
    c.execute("update quiz_items set skipped_at = now() where id = %s", (q3["item"],))
    _as(c, a["owner"])
    assert _fn(c, grade, a3["answer"], None, False, cost.CHAT_MODEL) == {"ok": False, "reason": "skipped"}
    assert _fn(c, grade, str(uuid.uuid4()), None, False, cost.CHAT_MODEL) == {"ok": False, "reason": "no_answer"}


def test_quiz_busy_waits_ninety_seconds_for_an_open_chat_request(accounts):
    c, a = accounts
    _owner(c)
    young = _seed_usage(c, a["owner"], c.execute("select now() - interval '10 seconds'").fetchone()[0],
                        "reserved", 0.3, purpose="chat")
    _as(c, a["owner"])
    assert _ask(c) == {"ok": False, "reason": "chat_busy"}
    _owner(c)
    c.execute("insert into chat_usage (user_id, kind, reservation, cost_usd) values (%s, 'released', %s, 0)",
              (a["owner"], young))
    _seed_usage(c, a["owner"], c.execute("select now() - interval '120 seconds'").fetchone()[0],
                "reserved", 0.3, purpose="chat")                       # open, but older than the wait
    _seed_usage(c, a["owner"], c.execute("select now()").fetchone()[0], "reserved", 0.3, purpose="grade")
    _as(c, a["owner"])
    assert _ask(c)["ok"]


def test_quiz_rows_are_written_once_and_a_subject_is_asked_once(accounts):
    from psycopg.errors import CheckViolation, InsufficientPrivilege, UniqueViolation

    c, _ = accounts
    q = _ask(c)
    ans = _fn(c, "quiz_answer(%s::uuid, 'Hold.', 55)", q["item"])
    g = _fn(c, f"quiz_grade(%s::uuid, 1, 1, 1, 1, 1, {NR}, null, false, %s)", ans["answer"], cost.CHAT_MODEL)
    assert g["ok"] and g["keepable"] is False
    for sql in ("insert into quiz_answers (quiz_item_id, answer, confidence) values (gen_random_uuid(), 'x', 1)",
                "update quiz_answers set answer = 'x'", "delete from quiz_grades", "update quiz_items set question = 'x'",
                "insert into quiz_items (subject_kind) values ('day')"):
        with pytest.raises(InsufficientPrivilege):
            c.execute(sql)
    _owner(c)
    for sql in ("update quiz_answers set answer = 'changed'", "update quiz_grades set mechanism = 0",
                "update quiz_grades set evidence_reason = 'changed'", "update quiz_items set question = 'changed'",
                "update quiz_items set skipped_at = null", "update quiz_items set reasoning_only = not reasoning_only"):
        with pytest.raises(CheckViolation):
            c.execute(sql)
    with pytest.raises(UniqueViolation):
        c.execute("insert into quiz_items (user_id, thread_id, subject_kind, subject_key, subject_date, question, "
                  "reasoning_only) select user_id, thread_id, subject_kind, subject_key, subject_date, 'again', "
                  "reasoning_only from quiz_items")
    with pytest.raises(UniqueViolation):
        c.execute("insert into quiz_answers (quiz_item_id, user_id, answer, confidence) "
                  "select quiz_item_id, user_id, 'again', 1 from quiz_answers")
    # The table owner may delete by hand (README), grade first.
    c.execute("delete from quiz_grades")
    c.execute("delete from quiz_answers")
    assert c.execute("select count(*) from quiz_answers").fetchone() == (0,)


def _reasons(**kw) -> str:
    return json.dumps({**dict.fromkeys(MARKS), **kw})


def test_a_reasoning_only_item_stores_mechanism_and_direction_as_not_graded(accounts):
    """The planner's 1700 amend (i): an item with no stored cause (a view always) is asked reasoning-only, once; its
    grade stores mechanism and direction as null, never 0, and a reason for a mark not graded is dropped."""
    from psycopg.errors import CheckViolation, NotNullViolation

    c, _ = accounts
    grade = "quiz_grade(%s::uuid, %s, %s, 1, 2, 1, %s::jsonb, null, false, %s)"
    assert _ask(c, key="gold-view", kind="view", day="2024-12-05", reasoning_only=False) == \
        {"ok": False, "reason": "bad_args"}                                # a view is always reasoning-only
    assert _fn(c, "quiz_ask('day', '2024-12-04', '2024-12-04', 'q?', 'Quiz', null)") == \
        {"ok": False, "reason": "bad_args"}
    for title in ("", "   ", "x" * 201):                                   # the route writes the thread's title
        assert _ask(c, key="2024-12-04", kind="day", day="2024-12-04", title=title) == \
            {"ok": False, "reason": "bad_args"}, title
    assert _fn(c, "quiz_ask('day', '2024-12-04', '2024-12-04', 'q?', null, false)") == \
        {"ok": False, "reason": "bad_args"}
    q = _ask(c, key="gold-view", kind="view", day="2024-12-05", title="Quiz: your view from December 5, 2024")
    assert _fn(c, "chat_open_quiz()")["reasoning_only"] is True
    assert c.execute("select title from chat_threads where id = %s", (q["thread"],)).fetchone() == \
        ("Quiz: your view from December 5, 2024",)
    ans = _fn(c, "quiz_answer(%s::uuid, 'Gold rises.', 60)", q["item"])["answer"]
    for mech, dirn in ((1, 1), (1, None), (None, 1), (0, 0)):
        assert _fn(c, grade, ans, mech, dirn, _reasons(), cost.CHAT_MODEL) == {"ok": False, "reason": "grade_shape"}, \
            (mech, dirn)
    g = _fn(c, grade, ans, None, None, _reasons(mechanism="Rates.", direction="Up.",
                                                evidence="You named real yields but gave no figure."),
            cost.CHAT_MODEL)
    assert g["ok"] and g["reasons_dropped"] == ["mechanism", "direction"] and g["lesson_dropped"] is False
    assert c.execute("select mechanism, direction, evidence, mechanism_reason, direction_reason, evidence_reason "
                     "from quiz_grades where id = %s", (g["grade"],)).fetchone() == \
        (None, None, 1, None, None, "You named real yields but gave no figure.")
    # An item with a stored cause takes both marks, always.
    q2 = _ask(c, key="2024-12-03", kind="day", day="2024-12-03")
    assert _fn(c, "chat_open_quiz()")["reasoning_only"] is False
    a2 = _fn(c, "quiz_answer(%s::uuid, 'Yields.', 40)", q2["item"])["answer"]
    for mech, dirn in ((None, None), (2, None), (None, 0)):
        assert _fn(c, grade, a2, mech, dirn, _reasons(), cost.CHAT_MODEL) == {"ok": False, "reason": "grade_shape"}
    assert _fn(c, grade, a2, 2, 0, _reasons(), cost.CHAT_MODEL)["ok"]
    # The rows' own checks, as the table owner (which item a grade belongs to is quiz_grade's to check).
    q3 = _ask(c, key="2024-12-04", kind="day", day="2024-12-04")
    a3 = _fn(c, "quiz_answer(%s::uuid, 'Oil.', 40)", q3["item"])["answer"]
    _owner(c)
    ins = ("insert into quiz_grades (answer_id, user_id, mechanism, direction, evidence, alternative, calibration, "
           "mechanism_reason, direction_reason, lesson_keepable, model) select id, user_id, %s, %s, 1, 1, 1, %s, %s, "
           "false, 'm' from quiz_answers where id = %s")
    for row in ((None, 1, None, None), (1, None, None, None), (None, None, "Rates.", None), (None, None, None, "Up.")):
        with pytest.raises(CheckViolation):
            c.execute(ins, (*row, a3))
    with pytest.raises(CheckViolation):                                    # a view is reasoning-only in the row too
        c.execute("insert into quiz_items (user_id, thread_id, subject_kind, subject_key, subject_date, question, "
                  "reasoning_only) select user_id, thread_id, 'view', 'other-view', subject_date, 'q', false "
                  "from quiz_items limit 1")
    with pytest.raises(NotNullViolation):
        c.execute("insert into quiz_items (user_id, thread_id, subject_kind, subject_key, subject_date, question) "
                  "select user_id, thread_id, 'day', '2024-12-06', subject_date, 'q' from quiz_items limit 1")


REASONS = [
    "Payrolls beat; yields rose.", "x" * 140, "x" * 141, "", "   ", "See https://example.org first.",
    "see https://x.y", "Read www.Example first.", "a <b> tag", "Check reuters.com daily.", "Fed.Rates moved",
    "U.S. data led; e.g. jobs.", "Mr. Powell spoke at 2 p.m.", "Payrolls beat on [[day:2026-12-08]].",
]


def test_a_mark_s_reason_is_stored_clean_or_dropped_never_the_grade(accounts):
    """The planner's 1700 amend (iii): each mark's reason is null or a clean string of at most 140 characters. The
    quiz_reason domain's CHECK and quiz_grade's drop rule agree; an unclean reason is dropped and named, the grade
    (already paid for) and its lesson kept; a p_reasons of any other shape writes nothing."""
    from psycopg.errors import CheckViolation

    c, a = accounts
    q = _ask(c)
    ans = _fn(c, "quiz_answer(%s::uuid, 'Hold.', 55)", q["item"])["answer"]
    lesson = "Name the release before the cause."
    grade = "quiz_grade(%s::uuid, 2, 1, 1, 0, 2, %s::jsonb, %s, true, %s)"
    failing = []
    for text in REASONS:
        _owner(c)
        try:
            c.execute("select %s::quiz_reason", (text,))
            ok = True
        except CheckViolation:
            ok = False
        if not ok:
            failing.append(text)
        _as(c, a["owner"])
        g = _fn(c, grade, ans, json.dumps(dict.fromkeys(MARKS, text)), lesson, cost.CHAT_MODEL)
        assert (g["ok"], g["reasons_dropped"], g["lesson_dropped"], g["keepable"]) == \
            (True, [] if ok else list(MARKS), False, True), text
        _owner(c)
        assert c.execute("select mechanism_reason, direction_reason, evidence_reason, alternative_reason, "
                         "calibration_reason, lesson, mechanism from quiz_grades where id = %s",
                         (g["grade"],)).fetchone() == (*([text if ok else None] * 5), lesson, 2), text
        c.execute("delete from quiz_grades")                                # undo by hand for the next case
    # Pinned, not chosen: a day token and "U.S." or "e.g." pass the check and are stored as written; a dot inside a
    # word followed by two letters ("Fed.Rates") reads as a domain and is dropped. Reasons name no day (the prompt).
    assert failing == ["x" * 141, "", "   ", "See https://example.org first.", "see https://x.y",
                       "Read www.Example first.", "a <b> tag", "Check reuters.com daily.", "Fed.Rates moved"]
    # Only the unclean reason goes; the others stay.
    _as(c, a["owner"])
    g = _fn(c, grade, ans, _reasons(mechanism="Payrolls beat.", calibration="See https://example.org"), lesson,
            cost.CHAT_MODEL)
    assert g["reasons_dropped"] == ["calibration"]
    _owner(c)
    assert c.execute("select mechanism_reason, calibration_reason from quiz_grades where id = %s",
                     (g["grade"],)).fetchone() == ("Payrolls beat.", None)
    c.execute("delete from quiz_grades")
    _as(c, a["owner"])
    for rs in (None, "[]", "{}", json.dumps(dict.fromkeys(MARKS[:4])), json.dumps({**dict.fromkeys(MARKS), "x": None}),
               _reasons(evidence=1), _reasons(evidence={"text": "x"}), _reasons(evidence=["x"]), _reasons(evidence=True)):
        assert _fn(c, grade, ans, rs, lesson, cost.CHAT_MODEL) == {"ok": False, "reason": "bad_args"}, rs
    _owner(c)
    assert c.execute("select count(*) from quiz_grades").fetchone() == (0,)


# ------------------------------------------------------------------ messages
def _append(c, thread, role, text=None, content=None):
    return _fn(c, "chat_append(%s::uuid, %s, %s, %s::jsonb)", thread, role, text,
               json.dumps(content) if content is not None else None)


def test_messages_are_appended_in_order_and_written_once(accounts):
    from psycopg.errors import CheckViolation, InsufficientPrivilege

    c, a = accounts
    t = a["thread"]
    assert _append(c, t, "context", content={"today": "2024-12-05"})["seq"] == 1
    assert _append(c, t, "context", content={"today": "2024-12-05"}) == {"ok": False, "reason": "context_exists"}
    u = _append(c, t, "user", "Why did yields jump?")
    assert u["seq"] == 2
    asst = _append(c, t, "assistant", "Payrolls.", [{"type": "text", "text": "Payrolls."}])
    # A tool row of 12,000 three-byte characters: 36,000 bytes, well inside the 32,000-character cap.
    wide = [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "€" * 12000}]
    assert _append(c, t, "tool", content=wide)["ok"]
    assert _append(c, t, "tool", content=[{"type": "tool_result", "content": "x" * 32001}]) == \
        {"ok": False, "reason": "bad_args"}
    for role, text, content in (("user", " ", None), ("user", "x" * 8001, None), ("user", "x", []),
                                ("assistant", "x", None), ("tool", "x", []), ("context", None, None),
                                ("system", "x", None)):
        assert _append(c, t, role, text, content) == {"ok": False, "reason": "bad_args"}, role
    fresh = str(c.execute("insert into chat_threads (title) values ('t2') returning id").fetchone()[0])
    _append(c, fresh, "user", "hello there")
    assert _append(c, fresh, "context", content={}) == {"ok": False, "reason": "bad_args"}   # only at seq 1
    assert _append(c, str(uuid.uuid4()), "user", "x") == {"ok": False, "reason": "unknown_thread"}
    # Marks, once, on an assistant row.
    assert _fn(c, "chat_mark(%s::uuid, %s::jsonb)", asst["message"], '{"figures": "ok"}') == {"ok": True}
    assert _fn(c, "chat_mark(%s::uuid, %s::jsonb)", asst["message"], '{}') == {"ok": False, "reason": "already_marked"}
    assert _fn(c, "chat_mark(%s::uuid, %s::jsonb)", u["message"], '{}') == {"ok": False, "reason": "not_assistant"}
    assert c.execute("select seq, role from chat_messages where thread_id = %s order by seq", (t,)).fetchall() == \
        [(1, "context"), (2, "user"), (3, "assistant"), (4, "tool")]
    # The browser holds no write grant; were one granted by mistake, the trigger still refuses.
    for sql in ("update chat_messages set text = 'x'", "delete from chat_messages",
                "insert into chat_messages (thread_id, seq, role, text) values (gen_random_uuid(), 9, 'user', 'x')"):
        with pytest.raises(InsufficientPrivilege):
            c.execute(sql)
    _owner(c)
    c.execute("grant update, delete, truncate on chat_messages, chat_memories to authenticated")
    c.execute("create policy slipped on chat_messages for all to authenticated using (true) with check (true)")
    _as(c, a["owner"])
    for sql in ("update chat_messages set text = text", "delete from chat_messages",
                "truncate chat_messages, chat_memories"):
        with pytest.raises(CheckViolation):
            c.execute(sql)
    _owner(c)
    c.execute("drop policy slipped on chat_messages")
    c.execute("revoke update, delete, truncate on chat_messages, chat_memories from authenticated")
    for sql in ("update chat_messages set text = 'changed' where role = 'user'",
                "update chat_messages set marks = null where marks is not null",
                "update chat_messages set marks = '{}' where marks is not null"):
        with pytest.raises(CheckViolation):
            c.execute(sql)
    # The table owner deletes a thread by hand; its messages go with it.
    c.execute("delete from chat_threads where id = %s", (t,))
    assert c.execute("select count(*) from chat_messages where thread_id = %s", (t,)).fetchone() == (0,)


def test_a_thread_is_archived_once_and_never_deleted_from_the_browser(accounts):
    from psycopg.errors import CheckViolation, InsufficientPrivilege

    c, a = accounts
    t = a["thread"]
    c.execute("update chat_threads set title = 'renamed', archived_at = '2000-01-01' where id = %s", (t,))
    at = c.execute("select archived_at from chat_threads where id = %s", (t,)).fetchone()[0]
    assert at.year > 2000                                              # the server's time, not the browser's
    with pytest.raises(CheckViolation):
        c.execute("update chat_threads set archived_at = null where id = %s", (t,))
    # An archived thread takes no message and no reservation (the route keeps its own check too).
    assert _append(c, t, "user", "an archived thread takes no message") == {"ok": False, "reason": "archived"}
    assert _reserve(c, t, 0.1) == {"ok": False, "reason": "archived"}
    assert c.execute("select count(*) from chat_messages where thread_id = %s", (t,)).fetchone() == (0,)
    for sql in ("delete from chat_threads", "update chat_threads set user_id = gen_random_uuid()",
                "select user_id from chat_threads"):
        with pytest.raises(InsufficientPrivilege):
            c.execute(sql)


def test_a_thread_with_an_unfinished_quiz_is_not_archived_and_a_quiz_can_always_be_skipped(accounts):
    """The planner's 1700 amend: archiving a quiz thread whose item is neither skipped nor graded is refused
    (quiz_unfinished), since an archived thread takes no grade request and an open quiz closes chat everywhere;
    once skipped or graded it archives. quiz_skip never reads the thread, so an item in an archived thread (only
    by hand) can always be skipped."""
    from psycopg.errors import CheckViolation

    c, a = accounts
    archive = "update chat_threads set archived_at = now() where id = %s"
    q = _ask(c)
    with pytest.raises(CheckViolation, match="quiz_unfinished"):            # open
        c.execute(archive, (q["thread"],))
    ans = _fn(c, "quiz_answer(%s::uuid, 'Hold.', 55)", q["item"])["answer"]
    with pytest.raises(CheckViolation, match="quiz_unfinished"):            # answered, not graded
        c.execute(archive, (q["thread"],))
    assert _fn(c, f"quiz_grade(%s::uuid, 1, 1, 1, 1, 1, {NR}, null, false, %s)", ans, cost.CHAT_MODEL)["ok"]
    c.execute(archive, (q["thread"],))                                      # graded: archives
    q2 = _ask(c, key="cpi-2024-12-11", day="2024-12-11")
    assert _fn(c, "quiz_skip(%s::uuid)", q2["item"])["ok"]
    c.execute(archive, (q2["thread"],))                                     # skipped: archives
    assert c.execute("select count(archived_at) from chat_threads where id in (%s, %s)",
                     (q["thread"], q2["thread"])).fetchone() == (2,)
    c.execute(archive, (a["thread"],))                                      # a thread with no quiz: archives
    # An open item whose thread was archived by hand, past the trigger: chat stays closed, and skip gets out.
    q3 = _ask(c, key="2024-12-03", kind="day", day="2024-12-03")
    _owner(c)
    c.execute("set session_replication_role = replica")
    c.execute(archive, (q3["thread"],))
    c.execute("set session_replication_role = origin")
    _as(c, a["owner"])
    fresh = str(c.execute("insert into chat_threads (title) values ('t3') returning id").fetchone()[0])
    assert _reserve(c, fresh, 0.1) == {"ok": False, "reason": "quiz_open", "resets_at": None}
    assert _fn(c, "quiz_skip(%s::uuid)", q3["item"])["ok"]
    assert _reserve(c, fresh, 0.1)["ok"]


# ------------------------------------------------------------------ memories
def _remember(c, kind, text, source, change=None, check_by=None, supersedes=None):
    return _fn(c, "chat_remember(%s, %s, %s, %s::date, %s::uuid, %s::uuid)", kind, text, change, check_by, source,
               supersedes)


def test_span_vectors_hold_against_the_sql_functions(accounts):
    c, a = accounts
    t = a["thread"]
    assert SPANS["min_chars"] == 12 and SPANS["max_chars"] == 300
    for case in SPANS["cases"]:
        _owner(c)
        got = c.execute("select public.chat_norm(%s), public.chat_norm(%s), "
                        "public.chat_span_ok(public.chat_norm(%s), public.chat_norm(%s))",
                        (case["message"], case["span"], case["span"], case["message"])).fetchone()
        assert got == (case["norm_message"], case["norm_span"], case["span_ok"]), case["name"]
        _as(c, a["owner"])
        m = _append(c, t, "user", case["message"])["message"]
        r = _remember(c, "profile", case["span"], m)
        assert r["ok"] is case["remember_ok"], case["name"]
        if r["ok"]:
            assert c.execute("select text, origin from chat_memories where id = %s", (r["memory"],)).fetchone() == \
                (case["stored"], "owner_words")
        else:
            fits = SPANS["min_chars"] <= len(case["norm_span"]) <= SPANS["max_chars"]
            assert r["reason"] == ("not_owner_words" if fits else "bad_args"), case["name"]


def test_a_memory_is_the_owner_s_own_words_or_a_kept_clean_lesson(accounts):
    from psycopg.errors import CheckViolation, InsufficientPrivilege

    c, a = accounts
    t = a["thread"]
    m1 = _append(c, t, "user", "I think the jobs data mattered more than the Fed this week.")["message"]
    m2 = _append(c, t, "user", "I'd change my mind if wages cool while yields keep rising.")["message"]
    tool = _append(c, t, "tool", content=[{"type": "tool_result", "content": "the jobs data mattered more"}])
    asst = _append(c, t, "assistant", "the jobs data mattered more than the Fed", [{"type": "text", "text": "x"}])
    other = str(c.execute("insert into chat_threads (title) values ('other') returning id").fetchone()[0])
    elsewhere = _append(c, other, "user", "Oil falls if supply rises next quarter.")["message"]
    view = "the jobs data mattered more than the Fed"
    change = "I’d change my mind if wages cool"                     # curly: normalised to the typed straight quote
    v = _remember(c, "view", view, m1, change, "2025-01-10")
    assert v["ok"]
    assert c.execute("select text, change_my_mind, check_by::text, status from chat_memories where id = %s",
                     (v["memory"],)).fetchone() == (view, "I'd change my mind if wages cool", "2025-01-10", "active")
    for src in (asst["message"], tool["message"]):                     # S1: only a 'user' row is the owner's words
        assert _remember(c, "view", view, src) == {"ok": False, "reason": "not_owner_words"}
    assert _remember(c, "view", view, m2) == {"ok": False, "reason": "not_owner_words"}   # not in its source
    assert _remember(c, "view", view, m1, "Oil falls if supply rises") == {"ok": False, "reason": "not_owner_words"}
    assert _remember(c, "view", "Oil falls if supply rises", elsewhere)["ok"]
    assert _remember(c, "profile", view, m1, change) == {"ok": False, "reason": "bad_args"}    # a view's fields only
    assert _remember(c, "lesson", view, m1) == {"ok": False, "reason": "bad_args"}
    assert _remember(c, "view", view, str(uuid.uuid4())) == {"ok": False, "reason": "unknown_message"}
    # Supersedes: the old memory retired in the same call, once, of the same kind.
    v2 = _remember(c, "view", "the jobs data mattered more", m1, supersedes=v["memory"])
    assert v2["ok"]
    assert c.execute("select status, retired_at is not null from chat_memories where id = %s",
                     (v["memory"],)).fetchone() == ("retired", True)
    assert _remember(c, "view", "the jobs data mattered", m1, supersedes=v["memory"]) == \
        {"ok": False, "reason": "bad_args"}
    p = _remember(c, "profile", "I think the jobs data mattered", m1)
    assert _remember(c, "view", "I think the jobs data", m1, supersedes=p["memory"]) == \
        {"ok": False, "reason": "bad_args"}
    # Retiring is the one direct write, once.
    c.execute("update chat_memories set status = 'retired' where id = %s", (p["memory"],))
    with pytest.raises(CheckViolation):
        c.execute("update chat_memories set status = 'active' where id = %s", (p["memory"],))
    for sql in ("update chat_memories set text = 'x'", "delete from chat_memories",
                "insert into chat_memories (kind, origin, text) values ('view', 'owner_words', 'x')"):
        with pytest.raises(InsufficientPrivilege):
            c.execute(sql)
    # A lesson: kept from a keepable grade only, once, its text the grade's.
    q = _ask(c)
    ans = _fn(c, "quiz_answer(%s::uuid, 'Hold.', 55)", q["item"])["answer"]
    lesson = "Name the release and its surprise before naming it the cause."
    g = _fn(c, f"quiz_grade(%s::uuid, 2, 2, 1, 0, 1, {NR}, %s, true, %s)", ans, lesson, cost.CHAT_MODEL)
    kept = _fn(c, "chat_keep_lesson(%s::uuid)", g["grade"])
    assert kept["ok"]
    assert c.execute("select kind, origin, text from chat_memories where id = %s", (kept["memory"],)).fetchone() == \
        ("lesson", "tutor", lesson)
    assert _fn(c, "chat_keep_lesson(%s::uuid)", g["grade"]) == {"ok": False, "reason": "already_kept"}
    q2 = _ask(c, key="cpi-2024-12-11")
    ans2 = _fn(c, "quiz_answer(%s::uuid, 'Hot.', 55)", q2["item"])["answer"]
    g2 = _fn(c, f"quiz_grade(%s::uuid, 1, 1, 1, 1, 1, {NR}, %s, false, %s)", ans2, lesson, cost.CHAT_MODEL)
    assert g2["keepable"] is False
    assert _fn(c, "chat_keep_lesson(%s::uuid)", g2["grade"]) == {"ok": False, "reason": "not_keepable"}
    assert _fn(c, "chat_keep_lesson(%s::uuid)", str(uuid.uuid4())) == {"ok": False, "reason": "unknown_grade"}
    # By hand, as the table owner: a lesson's text is the grade's whatever is sent; a thread deleted by hand leaves
    # its memories, their source gone.
    _owner(c)
    with pytest.raises(CheckViolation):
        c.execute("insert into chat_memories (user_id, kind, origin, text, source_grade_id) "
                  "values (%s, 'lesson', 'tutor', 'x', %s)", (a["owner"], g2["grade"]))
    c.execute("delete from chat_threads where id = %s", (t,))
    assert c.execute("select count(*), count(source_message_id) from chat_memories where kind = 'view' "
                     "and id in (%s, %s)", (v["memory"], v2["memory"])).fetchone() == (2, 0)


LESSONS = [
    "Name the release before the cause.", "x" * 300, "x" * 301, "", "   ", "See https://example.org first.",
    "Read www.Example first.", "a <b> tag", "Check reuters.com daily.", "Fed.Rates moved", "U.S. data led; e.g. jobs.",
    "The 2.5% move in 10-yr yields.", "Read it at example dot com", "ftp://x", "Mr. Powell spoke at 2 p.m.",
]


def test_the_lesson_check_and_chat_lesson_ok_agree(accounts):
    from psycopg.errors import CheckViolation

    c, a = accounts
    q = _ask(c)
    ans = _fn(c, "quiz_answer(%s::uuid, 'Hold.', 55)", q["item"])["answer"]
    _owner(c)
    for text in LESSONS:
        ok = c.execute("select public.chat_lesson_ok(%s)", (text,)).fetchone()[0]
        c.execute("begin")
        try:
            c.execute("insert into quiz_grades (answer_id, user_id, mechanism, direction, evidence, alternative, "
                      "calibration, lesson, lesson_keepable, model) values (%s, %s, 1, 1, 1, 1, 1, %s, true, 'm')",
                      (ans, a["owner"], text))
            passed = True
        except CheckViolation:
            passed = False
        c.execute("rollback")
        assert passed is ok, text
        _as(c, a["owner"])
        # N1: an unclean lesson drops the lesson, never the (already paid) grade.
        g = _fn(c, f"quiz_grade(%s::uuid, 1, 1, 1, 1, 1, {NR}, %s, true, %s)", ans, text, cost.CHAT_MODEL)
        assert (g["ok"], g["keepable"], g["lesson_dropped"]) == (True, ok, not ok), text
        _owner(c)
        assert c.execute("select lesson, lesson_keepable, mechanism from quiz_grades where id = %s",
                         (g["grade"],)).fetchone() == ((text if ok else None), ok, 1), text
        c.execute("delete from quiz_grades")                            # undo by hand for the next case
    assert [t for t in LESSONS if not c.execute("select public.chat_lesson_ok(%s)", (t,)).fetchone()[0]] == [
        "x" * 301, "", "   ", "See https://example.org first.", "Read www.Example first.", "a <b> tag",
        "Check reuters.com daily.", "Fed.Rates moved", "ftp://x"]
    # No lesson at all is not a dropped one.
    _as(c, a["owner"])
    g = _fn(c, f"quiz_grade(%s::uuid, 1, 1, 1, 1, 1, {NR}, null, true, %s)", ans, cost.CHAT_MODEL)
    assert (g["ok"], g["keepable"], g["lesson_dropped"]) == (True, False, False)


# Characters from every class the rule separates, all assigned by Unicode 6: letters of each case and kind, decimal
# digits of four scripts, letter and other numbers, marks, connector and other punctuation, spaces and symbols.
WORD_PROBES = "aZéßǅʰªº中アー한ΩяאกـÅ0٣५๙Ⅻ½²\u0301\u093e_-\u00a0\u3000€∑·"


def test_a_word_character_is_icu_s_letter_or_digit_whatever_the_ctype(accounts):
    """N4: chat_is_word pins the und-x-icu collation, so the span check does not follow LC_CTYPE. It equals the
    Python mirror (general category L* or Nd) on U+0001 to U+07FF and on the probes, and differs from [[:alnum:]]
    under a plain "C" ctype, which no accented letter passes. Not every plane: Python's unicodedata and the
    server's ICU can be different Unicode versions (here 15.0 and 15.1), which differ on newly assigned letters."""
    from mca import chat_fixtures as cf

    c, _ = accounts
    _owner(c)
    points = sorted(set(range(1, 0x800)) | {ord(ch) for ch in WORD_PROBES})
    sql = {i for (i,) in c.execute("select i from unnest(%s::int[]) i where public.chat_is_word(chr(i))", (points,))}
    assert sql == {i for i in points if cf._word(chr(i))}
    assert {ch for ch in WORD_PROBES if cf._word(ch)} == set("aZéßǅʰªº中アー한ΩяאกـÅ0٣५๙")
    assert c.execute("select public.chat_is_word('é'), 'é' collate \"C\" ~ '[[:alnum:]]', public.chat_is_word('½'), "
                     "public.chat_is_word('_'), public.chat_is_word('ab')").fetchone() == (True, False, False, False,
                                                                                          False)
    # The span vectors' answers hold under the pinned rule whatever the database's own default.
    assert {(k["name"], k["span_ok"]) for k in SPANS["cases"] if k["name"].startswith("a ")} >= {
        ("a letter with an accent is a letter", False), ("a fraction is not a letter or digit", True),
        ("a superscript is not a digit", True), ("a roman numeral is not a letter", True)}


# ------------------------------------------------------------------ who may
def test_no_one_but_the_owner_reads_or_writes_any_of_it(accounts):
    from psycopg.errors import InsufficientPrivilege

    c, a = accounts
    m = _append(c, a["thread"], "user", "I think the jobs data mattered more than the Fed.")["message"]
    _remember(c, "view", "the jobs data mattered more", m)
    q = _ask(c)
    ans = _fn(c, "quiz_answer(%s::uuid, 'Hold.', 55)", q["item"])["answer"]
    r = _reserve(c, q["thread"], 0.1, "grade", q["item"])["reservation"]
    assert _fn(c, "quiz_grade(%s::uuid, 1, 1, 1, 1, 1, %s::jsonb, null, false, %s)", ans,
               json.dumps(dict.fromkeys(MARKS, "A clean reason.")), cost.CHAT_MODEL)["ok"]
    calls = ["chat_limits()", "chat_spend()", "chat_open_quiz()",
             f"chat_reserve('{a['thread']}'::uuid, 0.1)",
             f"chat_settle('{r}'::uuid, true, 0.1, '{cost.CHAT_MODEL}', 1, 1, 0, 1, 1)",
             f"chat_append('{a['thread']}'::uuid, 'user', 'hi', null)", f"chat_mark('{m}'::uuid, '{{}}')",
             "quiz_ask('day', '2024-12-02', '2024-12-02', 'q?', 'Quiz', false)", f"quiz_skip('{q['item']}'::uuid)",
             f"quiz_answer('{q['item']}'::uuid, 'x', 1)",
             f"quiz_grade('{uuid.uuid4()}'::uuid, 1, 1, 1, 1, 1, {NR}, null, false, 'm')",
             f"chat_remember('view', 'the jobs data mattered', null, null, '{m}'::uuid)",
             f"chat_keep_lesson('{uuid.uuid4()}'::uuid)"]
    tables = ["chat_threads", "chat_messages", "quiz_items", "quiz_answers", "quiz_grades", "chat_memories"]
    for who in ("viewer", "other"):
        _as(c, a[who])
        for call in calls:
            assert c.execute(f"select public.{call}").fetchone()[0] == {"ok": False, "reason": "not_owner"}, call
        for t in tables:
            assert c.execute(f"select count(id) from {t}").fetchone() == (0,), (who, t)
        assert c.execute("select count(mechanism_reason) + count(calibration_reason) from quiz_grades").fetchone() \
            == (0,), who
        with pytest.raises(InsufficientPrivilege):
            c.execute("select count(*) from chat_usage")
        assert c.execute("update chat_threads set title = 'x' returning id").fetchall() == []
        assert c.execute("update chat_memories set status = 'retired' returning id").fetchall() == []
        with pytest.raises(InsufficientPrivilege):                      # RLS: no insert for anyone but the owner
            c.execute("insert into chat_threads (title) values ('mine')")
    c.execute("reset role")
    c.execute("set role anon")
    for call in calls:
        with pytest.raises(InsufficientPrivilege):
            c.execute(f"select public.{call}")
    for t in [*tables, "chat_usage"]:
        with pytest.raises(InsufficientPrivilege):
            c.execute(f"select count(*) from {t}")
    # The internal helpers have no browser grant at all.
    _as(c, a["owner"])
    for call in ("chat_constants()", "month_spend_usd(now())", "chat_norm('x')", "chat_span_ok('a', 'a')",
                 "chat_lesson_ok('x')", "chat_spent(now(), now(), now())", "chat_is_word('x')"):
        with pytest.raises(InsufficientPrivilege):
            c.execute(f"select public.{call}")
    _owner(c)
    for t in [*tables, "chat_usage"]:
        for priv in ("select", "insert", "update"):
            assert c.execute("select has_any_column_privilege('anon', %s, %s), "
                             "has_column_privilege('authenticated', %s, 'user_id', %s)",
                             (t, priv, t, priv)).fetchone() == (False, False), (t, priv)
        assert not c.execute("select has_table_privilege('authenticated', %s, 'delete')", (t,)).fetchone()[0]
    assert not c.execute("select has_any_column_privilege('authenticated', 'chat_usage', 'select')").fetchone()[0]
    # The 1700 amend's columns: the owner reads them through the column grants; no browser role writes them.
    for t, col in [("quiz_items", "reasoning_only"), *(("quiz_grades", f"{k}_reason") for k in MARKS)]:
        assert c.execute("select has_column_privilege('authenticated', %s, %s, 'select'), "
                         "has_column_privilege('authenticated', %s, %s, 'insert'), "
                         "has_column_privilege('authenticated', %s, %s, 'update'), "
                         "has_column_privilege('anon', %s, %s, 'select')",
                         (t, col) * 4).fetchone() == (True, False, False, False), (t, col)
    _as(c, a["owner"])
    assert c.execute("select count(mechanism_reason), count(reasoning_only) from quiz_grades, quiz_items").fetchone() \
        == (1, 1)


# ------------------------------------------------------------------ the fixture loads
def test_chat_json_loads_into_the_tables(pg_url):
    """Every fixture row fits the tables as the table owner writes them; open_quiz answers as the fixture says."""
    import psycopg

    owner = CHAT["owner"]
    with psycopg.connect(pg_url, autocommit=True) as c:
        c.execute("insert into app_owner (user_id) values (%s)", (owner,))
        c.execute("insert into auth.users (id, email, email_confirmed_at) values (%s, 'o@home.example', now())",
                  (owner,))
        for t in CHAT["threads"]:
            c.execute("insert into chat_threads (id, user_id, title) values (%s, %s, %s)", (t["id"], owner, t["title"]))
            if t["archived_at"]:
                c.execute("update chat_threads set archived_at = now() where id = %s", (t["id"],))
        for m in CHAT["messages"]:
            c.execute("insert into chat_messages (id, thread_id, user_id, seq, role, text, content) "
                      "values (%s, %s, %s, %s, %s, %s, %s)",
                      (m["id"], m["thread_id"], owner, m["seq"], m["role"], m["text"],
                       json.dumps(m["content"]) if m["content"] is not None else None))
            if m["marks"] is not None:
                c.execute("update chat_messages set marks = %s where id = %s", (json.dumps(m["marks"]), m["id"]))
        quiz = CHAT["quiz"]
        for i in quiz["items"]:
            c.execute("insert into quiz_items (id, user_id, thread_id, subject_kind, subject_key, subject_date, "
                      "question, facts, reasoning_only, asked_at) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                      (i["id"], owner, i["thread_id"], i["subject_kind"], i["subject_key"], i["subject_date"],
                       i["question"], json.dumps(i["facts"]) if i["facts"] is not None else None,
                       i["reasoning_only"], i["asked_at"]))
            if i["skipped_at"]:
                c.execute("update quiz_items set skipped_at = now() where id = %s", (i["id"],))
        for x in quiz["answers"]:
            c.execute("insert into quiz_answers (id, quiz_item_id, user_id, answer, confidence) "
                      "values (%s, %s, %s, %s, %s)", (x["id"], x["quiz_item_id"], owner, x["answer"], x["confidence"]))
        for g in quiz["grades"]:
            c.execute("insert into quiz_grades (id, answer_id, user_id, mechanism, direction, evidence, alternative, "
                      "calibration, mechanism_reason, direction_reason, evidence_reason, alternative_reason, "
                      "calibration_reason, lesson, lesson_keepable, model) values (%s, %s, %s, %s, %s, %s, %s, %s, "
                      "%s, %s, %s, %s, %s, %s, %s, %s)",
                      (g["id"], g["answer_id"], owner, g["mechanism"], g["direction"], g["evidence"],
                       g["alternative"], g["calibration"], *(g[f"{k}_reason"] for k in MARKS), g["lesson"],
                       g["lesson_keepable"], g["model"]))
        retire = []
        for m in CHAT["memories"]:
            c.execute("insert into chat_memories (id, user_id, kind, origin, text, change_my_mind, check_by, "
                      "source_message_id, source_grade_id, supersedes) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, "
                      "%s)", (m["id"], owner, m["kind"], m["origin"], m["text"], m["change_my_mind"], m["check_by"],
                              m["source_message_id"], m["source_grade_id"], m["supersedes"]))
            if m["status"] == "retired":
                retire.append(m["id"])
        for mid in retire:
            c.execute("update chat_memories set status = 'retired' where id = %s", (mid,))
        stored = c.execute("select id::text, text, status from chat_memories order by id").fetchall()
        assert stored == sorted((m["id"], m["text"], m["status"]) for m in CHAT["memories"])
        for m in CHAT["memories"]:
            if m["kind"] in ("view", "profile") and m["source_message_id"]:
                src = next(x for x in CHAT["messages"] if x["id"] == m["source_message_id"])
                assert src["role"] == "user"
                assert c.execute("select public.chat_span_ok(public.chat_norm(%s), public.chat_norm(%s))",
                                 (m["text"], src["text"])).fetchone() == (True,), m["id"]
        _as(c, owner)
        got = _fn(c, "chat_open_quiz()")
        want = quiz["open_quiz"]
        assert {k: v for k, v in got.items() if k != "asked_at"} == {k: v for k, v in want.items() if k != "asked_at"}
        thread = CHAT["threads"][0]["id"]
        assert _reserve(c, thread, 0.1) == quiz["reserve_chat_while_open"]


# ------------------------------------------------------------------ parity with the Python guard
MARCH = "2026-03"


def _seed_every_shape(c, owner):
    """One database with every spend shape each reader handles: briefs.usage entries (settled and unsettled
    reservations, other months, naive and offset times, string and null costs, no time), research rows and
    ledger entries either side of each other, and morning and chat rows opened, closed, closed next month and
    closed by a row from before the 40-day window."""
    usage = {
        "2026-03-02": [
            {"at": "2026-03-02T22:00:00+00:00", "run": "nightly", "cost_usd": 0.123456},
            {"at": "2026-03-02T22:01:00Z", "reservation": "r1", "cost_usd": 1.5},
            {"at": "2026-03-02T22:05:00Z", "settles": "r1", "cost_usd": 0.987654},
            {"at": "2026-03-03T01:00:00", "run": "cases", "cost_usd": "0.25"},
            {"at": "2026-02-28T23:59:59.999999Z", "cost_usd": 0.4},
            {"at": "2026-03-31T19:30:00-05:00", "cost_usd": 0.2},
            {"at": "", "cost_usd": 9},
            {"cost_usd": 9},
            {"at": "2026-03-04T00:00:00Z", "run": "episodes", "cost_usd": None},
            {"at": "2026-03-04T00:00:00Z", "reservation": "r2", "cost_usd": 0.75},
            {"at": "2026-03-01T00:00:00Z", "cost_usd": 1},
        ],
        "2026-03-05": [
            {"at": "2026-03-05T22:00:00Z", "settles": "r2", "cost_usd": 0.1},
            {"at": "2026-03-05T22:00:00Z", "run": "cases", "cost_usd": 0.333333},
            {"at": "2026-03-15T12:00:00+09:00", "cost_usd": 0.000001},
            {"at": "2026-04-01T00:00:00Z", "reservation": "r3", "cost_usd": 2.5},
        ],
        "2026-02-20": [{"at": "2026-02-20T22:00:00Z", "run": "episodes", "cost_usd": 0.6},
                       {"at": "2026-02-20T22:00:00Z", "cost_usd": 1.111111}],
        "2026-02-21": None,
        "2026-02-22": [],
    }
    for day, u in usage.items():
        c.execute("insert into briefs (date, data_pack, text_plain, pack_hash, usage) values (%s, '{}', '', %s, %s)",
                  (day, f"h{day}", json.dumps(u) if u is not None else None))
    c.execute("insert into instruments (ticker, asset_class) values ('NVDA', 'stock')")
    c.execute("insert into case_studies (ticker, day, research, sources, model, usage, cost_usd, validator, "
              "research_version, researched_at) values ('NVDA', '2026-01-02', '{}', '[]', 'm', '{}', 0.9, "
              "'{\"ok\": true, \"errors\": []}', 'r1', '2026-03-10T00:00:00Z')")
    eid = c.execute("insert into episodes (slug, title, start_date, cost_usd, researched_at) "
                    "values ('fiber-1996', 'Fiber', '1996-01-02', 0.2, '2026-03-11T00:00:00Z') returning id").fetchone()[0]
    c.execute("insert into analogies (slug, theme, episode_id, matches, breaks, anchors, cost_usd, researched_at) "
              "values ('ai-vs-fiber', 'ai_buildout', %s, '[1]', '[1, 2, 3]', '[1, 2]', 5, '2026-02-27T00:00:00Z')",
              (eid,))

    def morning(day, at, kind, cost_usd, gen=0, reservation=None):
        return c.execute("insert into morning_usage (date, at, kind, gen, reservation, cost_usd, entry) "
                         "values (%s, %s, %s, %s, %s, %s, '{}') returning id",
                         (day, at, kind, gen, reservation, cost_usd)).fetchone()[0]

    r = morning("2026-03-02", "2026-03-02T10:10:00Z", "reserved", 1.38)
    morning("2026-03-02", "2026-03-02T10:12:00Z", "settled", 0.41, reservation=r)
    r = morning("2026-03-03", "2026-03-03T10:10:00Z", "reserved", 1.2)
    morning("2026-03-03", "2026-03-03T10:11:00Z", "released", 0, reservation=r)
    morning("2026-03-03", "2026-03-03T10:20:00Z", "reserved", 1.3, gen=1)                       # open
    morning("2026-03-03", "2026-03-03T10:30:00Z", "code", 0)
    r = morning("2026-02-27", "2026-02-27T10:00:00Z", "reserved", 1.1)
    morning("2026-02-27", "2026-03-01T00:00:01Z", "settled", 0.5, reservation=r)                # closed next month
    r = morning("2026-01-15", "2026-01-15T10:00:00Z", "reserved", 1.0)
    morning("2026-01-15", "2026-03-02T00:00:00Z", "settled", 0.7, reservation=r)
    r = morning("2026-03-06", "2026-03-06T10:00:00+00:00", "reserved", 0.9)
    morning("2026-03-06", "2026-01-01T00:00:00Z", "settled", 0.2, reservation=r)                # before the window

    def chat(at, kind, cost_usd, reservation=None):
        return _seed_usage(c, owner, at, kind, cost_usd, reservation=reservation, purpose="chat")

    r = chat("2026-03-05T15:00:00Z", "reserved", 0.455)
    chat("2026-03-05T15:00:20Z", "settled", 0.45, r)
    r = chat("2026-03-06T15:00:00Z", "reserved", 0.455)
    chat("2026-03-06T15:00:01Z", "released", 0, r)
    chat("2026-03-07T15:00:00Z", "reserved", 0.5)                                                # open
    r = chat("2026-03-31T23:59:59Z", "reserved", 0.3)
    chat("2026-04-01T00:00:10Z", "settled", 0.29, r)                                             # closed next month
    r = chat("2026-03-05T16:00:00Z", "reserved", 0.4)
    chat("2026-01-01T00:00:00Z", "released", 0, r)                                               # before the window
    r = chat("2026-03-08T15:00:00Z", "reserved", 0.2)
    chat("2026-03-08T15:00:05Z", "settled", 0, r)                                                # opened, $0
    chat("2026-02-27T15:00:00Z", "reserved", 0.123457)                                           # last month, open


TIMES = ["2026-03-15T12:00:00+00:00", "2026-03-01T00:00:00+00:00", "2026-03-31T23:59:59.999999+00:00",
         "2026-02-10T08:00:00+00:00", "2026-04-01T00:00:00+00:00", "2026-04-20T00:00:00-04:00",
         "2026-01-20T00:00:00+00:00", "2025-12-31T18:00:00-05:00"]


def test_month_spend_usd_equals_the_python_guard_total(accounts, pg_url):
    from mca import store as st

    c, a = accounts
    _owner(c)
    _seed_every_shape(c, a["owner"])
    s = st.PgStore(pg_url)
    assert s.has_chat_tables()
    seen = set()
    for t in TIMES:
        at = dt.datetime.fromisoformat(t)
        sql = c.execute("select public.month_spend_usd(%s)", (at,)).fetchone()[0]
        py = s.total_month_spend(at)
        assert Decimal(repr(py)) == sql, (t, py, sql)
        chat_sql = c.execute("select round(public.chat_spent(date_trunc('month', %s at time zone 'UTC') at time zone "
                             "'UTC', (date_trunc('month', %s at time zone 'UTC') + interval '1 month') at time zone "
                             "'UTC', (date_trunc('month', %s at time zone 'UTC') - interval '40 days') at time zone 'UTC'), 6)",
                             (at, at, at)).fetchone()[0]
        assert Decimal(repr(s.chat_spend(at))) == chat_sql, t
        seen.add(sql)
    # Each time names a different total: the seed exercises every reader in every month it touches.
    assert len(seen) >= 5
    march = s.total_month_spend(dt.datetime(2026, 3, 15, tzinfo=UTC))
    # March by hand: briefs 0.123456 + 0.987654 + 0.25 + 0.75 + 1 (row 1) and 0.1 + 0.333333 + 0.000001 (row 2);
    # morning 0.41 + 1.3 + 0.5 + 0.7 + 0.9; chat 0.45 + 0.5 + 0.4; research tables 1.1 against ledger 0.583333.
    briefs = round(0.123456 + 0.987654 + 0.25 + 0.75 + 1, 6) + round(0.1 + 0.333333 + 0.000001, 6)
    want = briefs + 0.41 + 1.3 + 0.5 + 0.7 + 0.9 + 0.45 + 0.5 + 0.4 + (1.1 - 0.583333)
    assert march == pytest.approx(want, abs=1e-9)
