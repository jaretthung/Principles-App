"""The owner's chat (migration 20261210001700): the fixtures the page builds against, written from code.

  web/fixtures/prices.json        the price table and the chat limits, from brief/cost.py. The page's price table
                                  (web/lib/prices.ts) is held to it by a web test; chat_constants() in the migration
                                  by a Postgres test; cost.py by test_chat_fixtures.
  web/fixtures/span-vectors.json  the span rule chat_remember applies (norm, span_ok here, chat_norm and
                                  chat_span_ok in SQL): pytest runs every case against the SQL functions, vitest
                                  against the route's check.
  web/fixtures/figure-vectors.json  morning/numbers.py's figure tokens for a set of sentences, for the route's
                                  figure check to agree with.
  web/fixtures/chat.json          synthetic rows in the shape the tables and functions return: threads, messages of
                                  each role, memories of each kind and origin, quiz items in each state, and two spend
                                  days either side of the day cap with chat_reserve's answers. A Postgres test loads
                                  it into a database with the migration's checks.

Regenerate: PYTHONPATH=analyst/src python -m mca.chat_fixtures (from the repository root).
"""

from __future__ import annotations

import json
import re
import unicodedata
import uuid
from pathlib import Path

from .brief import cost
from .morning import numbers

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "web" / "fixtures"
PRICES_OUT = FIXTURES / "prices.json"
SPANS_OUT = FIXTURES / "span-vectors.json"
FIGURES_OUT = FIXTURES / "figure-vectors.json"
CHAT_OUT = FIXTURES / "chat.json"

DAY_ZONE, MONTH_ZONE = "America/New_York", "UTC"


# ------------------------------------------------------------- prices and limits
def prices() -> dict:
    return {
        "note": "Written by mca.chat_fixtures from analyst/src/mca/brief/cost.py; do not edit by hand.",
        "prices_read": cost.PRICES_READ,
        "per_million_tokens": cost.PRICES,
        "cache_write_x": cost.CACHE_WRITE,
        "web_search_per_1000": cost.WEB_SEARCH_PER_1000,
        "month_guard_usd": cost.MONTHLY_GUARD_USD,
        "chat": {
            "model": cost.CHAT_MODEL,
            "max_tokens": cost.CHAT_MAX_TOKENS,
            "max_input_tokens": cost.CHAT_MAX_INPUT_TOKENS,
            "max_rounds": cost.CHAT_MAX_ROUNDS,
            "call_max_usd": cost.CHAT_CALL_MAX_USD,
            "day_usd": cost.CHAT_DAY_USD,
            "month_usd": cost.CHAT_MONTH_USD,
            "quiz_busy_seconds": cost.CHAT_QUIZ_BUSY_SECONDS,
            "day_zone": DAY_ZONE,
            "month_zone": MONTH_ZONE,
            "estimate": "input tokens x cache_write_x x input price + max_tokens x output price, per million",
            "request_high_at_max_input_usd": round(cost.chat_request_high(cost.CHAT_MAX_INPUT_TOKENS), 6),
        },
    }


# ------------------------------------------------------------- the span rule
_WS = re.compile(r"[ \t\n\r\f\v]+")
_CURLY = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"'})
SPAN_MIN, SPAN_MAX = 12, 300


def norm(s: str | None) -> str:
    """chat_norm: curly quotes straight, each run of space, tab, newline, carriage return, form feed or vertical tab
    one space, the ends trimmed. Case kept; no Unicode normalisation."""
    return _WS.sub(" ", (s or "").translate(_CURLY)).strip(" ")


# chat_is_word: a letter or a decimal digit by ICU (Unicode general category L* or Nd), not str.isalnum, which also
# counts other numerics ('½', '²', 'Ⅻ'). The vectors hold the SQL's answer; this mirror follows them.
_WORD_CATEGORIES = {"Lu", "Ll", "Lt", "Lm", "Lo", "Nd"}


def _word(ch: str) -> bool:
    return unicodedata.category(ch) in _WORD_CATEGORIES


def span_ok(span: str, msg: str) -> bool:
    """chat_span_ok: `span` occurs in `msg` (both normalised) and starts and ends on word boundaries."""
    if not span or msg is None:
        return False
    start = msg.find(span)
    while start != -1:
        before = msg[start - 1] if start else ""
        after = msg[start + len(span)] if start + len(span) < len(msg) else ""
        if (not before or not _word(before) or not _word(span[0])) and \
                (not after or not _word(after) or not _word(span[-1])):
            return True
        start = msg.find(span, start + 1)
    return False


SPAN_CASES = [
    ("plain span", "I think the Fed holds rates in March.", "the Fed holds rates in March"),
    ("the whole message", "Rates stay high all year.", "Rates stay high all year."),
    ("curly quotes in the message", "I’d say “soft landing” is the base case.", "I'd say \"soft landing\" is the base case"),
    ("curly quotes in the span", "I'd say \"soft landing\" is the base case.", "I’d say “soft landing” is"),
    ("whitespace runs collapse", "Oil   falls\tif\nsupply  rises.", "Oil falls if supply rises"),
    ("ends trimmed", "Gold rises when real yields fall.", "  Gold rises when real yields fall.\n"),
    ("empty span", "Gold rises when real yields fall.", ""),
    ("only whitespace", "Gold rises when real yields fall.", " \t\n "),
    ("starts mid-word", "Gold rises when real yields fall.", "old rises when real"),
    ("ends mid-word", "Gold rises when real yields fall.", "Gold rises when real yie"),
    ("case differs", "Gold rises when real yields fall.", "gold rises when real yields"),
    ("not in the message", "Gold rises when real yields fall.", "Silver rises when yields fall"),
    ("starts on punctuation", "My view: (banks lead the rally).", "(banks lead the rally)."),
    ("second occurrence on a boundary", "unrates rise again; rates rise again", "rates rise again"),
    ("only a mid-word occurrence", "the surates rise fast", "rates rise fast"),
    ("a letter with an accent is a letter", "Her résumé matters here most.", "sumé matters here most"),
    ("a fraction is not a letter or digit", "Growth came in at 3½ percent this year.", "½ percent this year"),
    ("a superscript is not a digit", "The area grew to 40m² last quarter.", "² last quarter"),
    ("a roman numeral is not a letter", "ChapterⅫ covers the bond market.", "Ⅻ covers the bond market"),
    ("words, not meaning (the README's limit)", "I don't think rates will rise this year.", "rates will rise this year"),
    ("too short to remember", "Rates rise.", "Rates rise."),
]


def span_vectors() -> dict:
    cases = []
    for name, message, span in SPAN_CASES:
        m, s = norm(message), norm(span)
        ok = span_ok(s, m)
        cases.append({"name": name, "message": message, "span": span, "norm_message": m, "norm_span": s,
                      "span_ok": ok, "remember_ok": ok and SPAN_MIN <= len(s) <= SPAN_MAX,
                      "stored": s if ok and SPAN_MIN <= len(s) <= SPAN_MAX else None})
    return {
        "note": "Written by mca.chat_fixtures. chat_remember's rule: the span and the message are normalised (curly "
                "quotes straight; each run of space, tab, newline, carriage return, form feed or vertical tab one "
                "space; ends trimmed; case kept; no Unicode normalisation); the span must occur in the message with "
                "no letter or digit directly before or after it where its own first or last character is a letter "
                "or digit; and it must be 12 to 300 characters to be remembered. A letter or digit is Unicode "
                "general category L* or Nd, as ICU decides it (chat_is_word), not a language's isalnum: '½', '²' and "
                "'Ⅻ' are neither. The stored text is the normalised span. It proves the words are the owner's, not "
                "the meaning.",
        "min_chars": SPAN_MIN, "max_chars": SPAN_MAX,
        "cases": cases,
    }


# ------------------------------------------------------------- figure tokens
FIGURE_CASES = [
    "The S&P 500 fell 1.2% on Tuesday.",
    "Yields rose 12 bp to 4.35%.",
    "Payrolls grew by 166 thousand in November.",
    "Apple's buyback is $3.2 billion.",
    "The index fell −0.4% after the 8:30 a.m. release.",
    "Brent fell 2.87 percent, its lowest since December 3, 2024.",
    "Volume was 1,000,000 shares, against 2.9 million on average.",
    "The 2026 outlook is for 3 cuts.",
    "Spreads widened 15 basis points to 310 bps.",
]
FIGURE_MATCH_CASES = [
    ("The S&P 500 fell 1.2%.", ["S&P 500 index: 1.2% lower on the day"]),
    ("The S&P 500 fell 1.20%.", ["S&P 500 index: 1.2% lower on the day"]),      # digits as written: no rounding
    ("The S&P 500 fell -1.2%.", ["S&P 500 index: 1.2% lower on the day"]),      # the sign is part of the token
    ("Yields rose 12 bp.", ["10-year yield: +12 bp"]),
    ("Payrolls grew by 166 thousand.", ["nonfarm payrolls: 166k"]),
]


def _tok(t: tuple) -> list:
    return list(t)


def figure_vectors() -> dict:
    return {
        "note": "Written by mca.chat_fixtures from analyst/src/mca/morning/numbers.py. Each token is [sign, digits as "
                "written, class] or [\"date\", month, day]; a bare year 1990-2100 is no token; a clock time is "
                "refused (clock_times). unmatched: the sentence's tokens no passage holds, exactly.",
        "tokens": [{"text": t, "tokens": [_tok(x) for x in numbers.tokens(t)], "clock_times": numbers.clock_times(t)}
                   for t in FIGURE_CASES],
        "unmatched": [{"sentence": s, "passages": p, "unmatched": [_tok(x) for x in numbers.unmatched(s, p)]}
                      for s, p in FIGURE_MATCH_CASES],
    }


# ------------------------------------------------------------- chat.json (synthetic)
_NS = uuid.UUID("5d0c8a52-1700-4c1a-9a6e-000000001700")


def _id(name: str) -> str:
    return str(uuid.uuid5(_NS, name))


OWNER = _id("owner")


def chat() -> dict:
    t1, t2, tq = _id("thread:rates"), _id("thread:archived"), _id("thread:quiz-graded")
    tq_open, tq_ans, tq_skip = _id("thread:quiz-open"), _id("thread:quiz-answered"), _id("thread:quiz-skipped")
    tq_ro = _id("thread:quiz-reasoning-only")
    threads = [
        {"id": t1, "title": "Why did yields jump?", "created_at": "2024-12-05T14:02:11+00:00", "archived_at": None},
        {"id": t2, "title": "Gold and real yields", "created_at": "2024-12-02T15:40:00+00:00",
         "archived_at": "2024-12-03T09:12:00+00:00"},
        {"id": tq, "title": "Quiz: Tuesday, December 3, 2024", "created_at": "2024-12-04T13:00:00+00:00",
         "archived_at": None},
        {"id": tq_ans, "title": "Quiz: your view from December 5, 2024", "created_at": "2024-12-05T14:10:00+00:00",
         "archived_at": None},
        {"id": tq_skip, "title": "Quiz: Monday, December 2, 2024", "created_at": "2024-12-05T13:20:00+00:00",
         "archived_at": None},
        {"id": tq_open, "title": "Quiz: the FOMC decision of December 18, 2024",
         "created_at": "2024-12-05T15:00:00+00:00",
         "archived_at": None},
        {"id": tq_ro, "title": "Quiz: Friday, November 29, 2024", "created_at": "2024-12-03T13:00:00+00:00",
         "archived_at": None},
    ]
    use = "toolu_01SYNTHETIC"
    messages = [
        {"id": _id("m:ctx"), "thread_id": t1, "seq": 1, "role": "context", "text": None,
         "content": {"label": "context", "today": "2024-12-05", "attached_day": "2024-12-04"},
         "marks": None, "marked_at": None, "created_at": "2024-12-05T14:02:11+00:00"},
        {"id": _id("m:user1"), "thread_id": t1, "seq": 2, "role": "user",
         "text": "Why did the 10-year yield jump yesterday? I think the jobs data mattered more than the Fed.",
         "content": None, "marks": None, "marked_at": None, "created_at": "2024-12-05T14:02:11+00:00"},
        {"id": _id("m:asst1"), "thread_id": t1, "seq": 3, "role": "assistant", "text": "",
         "content": [{"type": "text", "text": "Let me read the day first."},
                     {"type": "tool_use", "id": use, "name": "read_day", "input": {"date": "2024-12-04"}}],
         "marks": None, "marked_at": None, "created_at": "2024-12-05T14:02:15+00:00"},
        {"id": _id("m:tool1"), "thread_id": t1, "seq": 4, "role": "tool", "text": None,
         "content": [{"type": "tool_result", "tool_use_id": use,
                      "content": json.dumps({"date": "2024-12-04", "glance": [
                          {"ticker": "TLT", "return": -0.0121, "z": -2.1, "percentile": 0.02}]})}],
         "marks": None, "marked_at": None, "created_at": "2024-12-05T14:02:16+00:00"},
        {"id": _id("m:asst2"), "thread_id": t1, "seq": 5, "role": "assistant",
         "text": "Long Treasuries (TLT) fell 1.21%, a move about 2.1 typical days in size. The stored day names no "
                 "cause, so I can't say the jobs data did it.",
         "content": [{"type": "text", "text": "Long Treasuries (TLT) fell 1.21%, a move about 2.1 typical days in "
                                              "size. The stored day names no cause, so I can't say the jobs data did "
                                              "it."}],
         "marks": {"figures": {"checked": 2, "unmatched": []}, "links": []},
         "marked_at": "2024-12-05T14:02:30+00:00", "created_at": "2024-12-05T14:02:29+00:00"},
        {"id": _id("m:user2"), "thread_id": t1, "seq": 6, "role": "user",
         "text": "Remember this: I’d change my mind if wages cool while yields keep rising.",
         "content": None, "marks": None, "marked_at": None, "created_at": "2024-12-05T14:03:40+00:00"},
        {"id": _id("m:user3"), "thread_id": t2, "seq": 1, "role": "user",
         "text": "I'm a long-term investor who checks the market once a day.",
         "content": None, "marks": None, "marked_at": None, "created_at": "2024-12-02T15:40:00+00:00"},
        {"id": _id("m:asst3"), "thread_id": t2, "seq": 2, "role": "assistant", "text": "Noted.",
         "content": [{"type": "text", "text": "Noted."}], "marks": None, "marked_at": None,
         "created_at": "2024-12-02T15:40:05+00:00"},
    ]
    items = [
        {"id": _id("q:graded"), "thread_id": tq, "subject_kind": "day", "subject_key": "2024-12-03",
         "subject_date": "2024-12-03", "question": "What moved long Treasuries on 2024-12-03, and how sure are you?",
         "facts": {"date": "2024-12-03", "cards": [{"ticker": "TLT", "return": -0.008}]},
         "reasoning_only": False, "asked_at": "2024-12-04T13:00:00+00:00", "skipped_at": None, "state": "graded"},
        {"id": _id("q:answered"), "thread_id": tq_ans, "subject_kind": "view", "subject_key": _id("mem:view"),
         "subject_date": "2024-12-05", "question": "Your view: the jobs data mattered more than the Fed. On the "
                                                   "next jobs report, what would you expect long yields to do?",
         "facts": None, "reasoning_only": True, "asked_at": "2024-12-05T14:10:00+00:00", "skipped_at": None,
         "state": "answered"},
        {"id": _id("q:skipped"), "thread_id": tq_skip, "subject_kind": "day", "subject_key": "2024-12-02",
         "subject_date": "2024-12-02", "question": "Which card on 2024-12-02 was the rarest move?",
         "facts": {"date": "2024-12-02"}, "reasoning_only": False, "asked_at": "2024-12-05T13:20:00+00:00",
         "skipped_at": "2024-12-05T13:21:00+00:00", "state": "skipped"},
        {"id": _id("q:open"), "thread_id": tq_open, "subject_kind": "event", "subject_key": "fomc-2024-12-18",
         "subject_date": "2024-12-18", "question": "Before the decision: what do you expect, and how sure are you?",
         "facts": {"event": "FOMC decision", "date": "2024-12-18"}, "reasoning_only": False,
         "asked_at": "2024-12-05T15:00:00+00:00", "skipped_at": None, "state": "open"},
        {"id": _id("q:reasoning-only"), "thread_id": tq_ro, "subject_kind": "day", "subject_key": "2024-11-29",
         "subject_date": "2024-11-29", "question": "Gold fell 1.2% on 2024-11-29 with no cause stored. What would "
                                                   "you check first, and how sure are you?",
         "facts": {"date": "2024-11-29", "cards": [{"ticker": "GLD", "return": -0.012}]}, "reasoning_only": True,
         "asked_at": "2024-12-03T13:00:00+00:00", "skipped_at": None, "state": "graded"},
    ]
    answers = [
        {"id": _id("a:graded"), "quiz_item_id": _id("q:graded"), "answer": "Rates: the jobs report beat.",
         "confidence": 60, "answered_at": "2024-12-04T13:02:00+00:00"},
        {"id": _id("a:answered"), "quiz_item_id": _id("q:answered"), "answer": "Up a little.",
         "confidence": 40, "answered_at": "2024-12-05T14:12:00+00:00"},
        {"id": _id("a:reasoning-only"), "quiz_item_id": _id("q:reasoning-only"),
         "answer": "The dollar first: a strong dollar day often pulls gold down.", "confidence": 50,
         "answered_at": "2024-12-03T13:02:00+00:00"},
    ]
    grades = [
        {"id": _id("g:graded"), "answer_id": _id("a:graded"), "mechanism": 2, "direction": 2, "evidence": 1,
         "alternative": 0, "calibration": 1,
         "mechanism_reason": "Payrolls beat and yields rose: the stored cause.",
         "direction_reason": "Long Treasuries fell, as you said.",
         "evidence_reason": "You named the report but not the size of the surprise.",
         "alternative_reason": "No other cause weighed, such as the auction.",
         "calibration_reason": "60% fits a right call with thin evidence.",
         "lesson": "Name the release and its surprise before naming it the cause; a beat alone is not a reason.",
         "lesson_keepable": True, "model": cost.CHAT_MODEL, "graded_at": "2024-12-04T13:02:40+00:00"},
        {"id": _id("g:reasoning-only"), "answer_id": _id("a:reasoning-only"), "mechanism": None, "direction": None,
         "evidence": 1, "alternative": 1, "calibration": 2,
         "mechanism_reason": None, "direction_reason": None,
         "evidence_reason": "The dollar is a fair first check; you gave no figure for it.",
         "alternative_reason": "You named one cause and left room for others.",
         "calibration_reason": None,
         "lesson": None, "lesson_keepable": False, "model": cost.CHAT_MODEL,
         "graded_at": "2024-12-03T13:02:30+00:00"},
    ]
    memories = [
        {"id": _id("mem:view"), "kind": "view", "origin": "owner_words",
         "text": "the jobs data mattered more than the Fed",
         "change_my_mind": "I'd change my mind if wages cool while yields keep rising", "check_by": "2025-01-10",
         "status": "active", "source_message_id": _id("m:user1"), "source_grade_id": None, "supersedes": None,
         "created_at": "2024-12-05T14:04:00+00:00", "retired_at": None},
        {"id": _id("mem:profile-old"), "kind": "profile", "origin": "owner_words",
         "text": "I'm a long-term investor", "change_my_mind": None, "check_by": None, "status": "retired",
         "source_message_id": _id("m:user3"), "source_grade_id": None, "supersedes": None,
         "created_at": "2024-12-02T15:41:00+00:00", "retired_at": "2024-12-02T15:42:00+00:00"},
        {"id": _id("mem:profile"), "kind": "profile", "origin": "owner_words",
         "text": "I'm a long-term investor who checks the market once a day.", "change_my_mind": None,
         "check_by": None, "status": "active", "source_message_id": _id("m:user3"), "source_grade_id": None,
         "supersedes": _id("mem:profile-old"), "created_at": "2024-12-02T15:42:00+00:00", "retired_at": None},
        {"id": _id("mem:lesson"), "kind": "lesson", "origin": "tutor", "text": grades[0]["lesson"],
         "change_my_mind": None, "check_by": None, "status": "active", "source_message_id": None,
         "source_grade_id": _id("g:graded"), "supersedes": None, "created_at": "2024-12-04T13:03:00+00:00",
         "retired_at": None},
    ]

    def res(name, at, est, purpose="chat"):
        return {"id": _id(f"u:{name}"), "at": at, "kind": "reserved", "purpose": purpose, "reservation": None,
                "cost_usd": est}

    def close(name, of, at, kind, c, rnd=1):
        return {"id": _id(f"u:{name}"), "at": at, "kind": kind, "purpose": None, "reservation": _id(f"u:{of}"),
                "cost_usd": c, "round": rnd if kind == "settled" else None}

    under = [
        res("a1", "2024-12-05T14:00:00-05:00", 0.455), close("a1s", "a1", "2024-12-05T14:00:20-05:00", "settled", 0.45),
        res("a2", "2024-12-05T14:01:00-05:00", 0.455), close("a2r", "a2", "2024-12-05T14:01:01-05:00", "released", 0),
        res("a3", "2024-12-05T15:00:00-05:00", 0.455), close("a3s", "a3", "2024-12-05T15:00:30-05:00", "settled", 0.45,
                                                              2),
        res("a4", "2024-12-05T15:30:00-05:00", 0.455), close("a4s", "a4", "2024-12-05T15:30:10-05:00", "settled", 0.30),
    ]
    at_cap = [
        res("b1", "2024-12-05T09:00:00-05:00", 0.50), close("b1s", "b1", "2024-12-05T09:00:20-05:00", "settled", 0.48),
        res("b2", "2024-12-05T10:00:00-05:00", 0.45),   # opened, never finished: counts at its estimate
        res("b3", "2024-12-05T11:00:00-05:00", 0.50), close("b3s", "b3", "2024-12-05T11:00:20-05:00", "settled", 0.49),
        res("b4", "2024-12-05T12:00:00-05:00", 0.50), close("b4s", "b4", "2024-12-05T12:00:20-05:00", "settled", 0.48),
    ]
    return {
        "synthetic": True,
        "note": "Written by mca.chat_fixtures. Synthetic rows in the shapes migration 20261210001700's tables and "
                "functions return (the browser never sees user_id; chat_usage is shown here for the spend cases "
                "only: the page reads chat_spend()). Ids are stable uuid5s.",
        "owner": OWNER,
        "limits": {"ok": True, "model": cost.CHAT_MODEL,
                   "prices": {"input": cost.PRICES[cost.CHAT_MODEL]["input"],
                              "output": cost.PRICES[cost.CHAT_MODEL]["output"],
                              "cache_read": cost.PRICES[cost.CHAT_MODEL]["cache_read"],
                              "cache_write_x": cost.CACHE_WRITE},
                   "prices_read": cost.PRICES_READ, "call_max_usd": cost.CHAT_CALL_MAX_USD,
                   "day_usd": cost.CHAT_DAY_USD, "month_usd": cost.CHAT_MONTH_USD,
                   "month_guard_usd": cost.MONTHLY_GUARD_USD, "day_zone": DAY_ZONE, "month_zone": MONTH_ZONE,
                   "max_rounds": cost.CHAT_MAX_ROUNDS, "max_tokens": cost.CHAT_MAX_TOKENS,
                   "max_input_tokens": cost.CHAT_MAX_INPUT_TOKENS, "quiz_busy_seconds": cost.CHAT_QUIZ_BUSY_SECONDS},
        "threads": threads,
        "messages": messages,
        "quiz": {"items": items, "answers": answers, "grades": grades,
                 "open_quiz": {"ok": True, "open": True, "item": _id("q:open"), "thread": tq_open,
                               "subject_kind": "event", "subject_key": "fomc-2024-12-18",
                               "subject_date": "2024-12-18", "reasoning_only": False,
                               "asked_at": "2024-12-05T15:00:00+00:00"},
                 "reserve_chat_while_open": {"ok": False, "reason": "quiz_open", "resets_at": None}},
        "memories": memories,
        "spend": {
            "day": "2024-12-05",
            "cases": [
                {"name": "under the day cap: settled, released and settled again", "rows": under,
                 "day_usd": 1.20, "estimate_usd": 0.50,
                 "reserve": {"ok": True, "remaining_day_usd": 0.30}},
                {"name": "at the cap: an open reservation counts at its estimate", "rows": at_cap,
                 "day_usd": 1.90, "estimate_usd": 0.11,
                 "reserve": {"ok": False, "reason": "day_cap", "resets_at": "2024-12-06T05:00:00+00:00"}},
                {"name": "over the call ceiling: refused, never clamped", "rows": [], "day_usd": 0.0,
                 "estimate_usd": 0.51, "reserve": {"ok": False, "reason": "over_call_max", "resets_at": None}},
            ],
        },
    }


def _dump(obj) -> str:
    return json.dumps(obj, indent=1, ensure_ascii=False) + "\n"


OUTPUTS = {"PRICES_OUT": prices, "SPANS_OUT": span_vectors, "FIGURES_OUT": figure_vectors, "CHAT_OUT": chat}


def write(paths: dict[str, Path] | None = None) -> list[Path]:
    """Write every fixture (to `paths` where given, for tests); the paths written."""
    out = []
    for name, build in OUTPUTS.items():
        p = (paths or {}).get(name) or globals()[name]
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(_dump(build()))
        out.append(p)
    return out


if __name__ == "__main__":
    for p in write():
        print(p)
