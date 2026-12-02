"""Read-only: the terms that come with each FRED series the app shows (no model, nothing stored).

FRED's website refused the data-sources session's container, so the per-series notices are read here, from the
API the nightly job already uses with FRED_API_KEY. For each series: its title and notes (fred/series), and the
release it belongs to with that release's notes and link (fred/series/release). Third-party copyright text,
for example on ICE BofA or S&P index series, usually sits in one of those notes. Every sentence that mentions
copyright, permission, a licence, reproduction or redistribution is listed. The full notes are kept, so a
person reads the exact wording; nothing is summarised. The task also saves the text of FRED's API terms of
use page, or why it could not be read.

`mca fredterms` writes reports/fredterms.json and reports/fredterms_api_terms.txt. About three calls a series.
"""

from __future__ import annotations

import html
import re
import time

from . import fred, http

API_TERMS_URL = "https://fred.stlouisfed.org/docs/api/terms_of_use.html"
PAUSE = 0.6                   # seconds between FRED calls; FRED allows far more, this keeps the job polite
TERMS_WORDS = re.compile(r"copyright|©|\(c\)|permission|licen[cs]|reproduc|redistribut|may not|prohibit",
                         re.IGNORECASE)
_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z(\"'])")


def series_ids() -> list[str]:
    """Every FRED series the app stores or compares with: the macro panel and the index twins."""
    from ..jobs import FRED_TWIN
    from ..panel import HISTORY_ONLY_SERIES, MACRO_SERIES

    return list(dict.fromkeys([*MACRO_SERIES, *HISTORY_ONLY_SERIES, *FRED_TWIN.values()]))


def terms_sentences(text: str | None) -> list[str]:
    """The sentences of `text` that mention copyright, permission, a licence, reproduction or redistribution."""
    if not text:
        return []
    flat = re.sub(r"\s+", " ", text).strip()
    return [s.strip() for s in _SENTENCE.split(flat) if TERMS_WORDS.search(s)]


def page_text(raw: str) -> str:
    """Visible text of an HTML page, one paragraph a line."""
    raw = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", raw)
    raw = re.sub(r"(?i)<br\s*/?>|</(p|div|h[1-6]|li|tr)>", "\n", raw)
    text = html.unescape(re.sub(r"<[^>]+>", " ", raw))
    return "\n".join(line for line in (re.sub(r"[ \t]+", " ", x).strip() for x in text.splitlines()) if line)


def read_series(sid: str, key: str, get=None, pause: float = PAUSE) -> dict:
    """Title, notes and release (with its notes) of one series, and the terms sentences of each. A failed call or a
    malformed answer marks this series as an error; the other series are still read."""
    get = get or (lambda path, **p: fred._get(path, key, **p))
    out: dict = {"id": sid}
    try:
        s = (get("series", series_id=sid).get("seriess") or [{}])[0]
        out.update(title=s.get("title"), units=s.get("units"), notes=s.get("notes"))
        time.sleep(pause)
        r = (get("series/release", series_id=sid).get("releases") or [{}])[0]
        out["release"] = {"id": r.get("id"), "name": r.get("name"), "link": r.get("link"), "notes": r.get("notes")}
        time.sleep(pause)
    except http.SourceError as e:
        out["error"] = str(e)[:200]
        return out
    except (ValueError, TypeError, AttributeError, KeyError, IndexError) as e:   # a malformed answer
        out["error"] = f"unexpected answer from FRED ({type(e).__name__})"
        return out
    out["terms_in_series_notes"] = terms_sentences(out.get("notes"))
    out["terms_in_release_notes"] = terms_sentences(out["release"].get("notes"))
    return out


def read_api_terms(session=None, timeout: float = 60) -> tuple[str, str | None]:
    """(status line, page text or None). One honest request; a refusal is recorded, never retried."""
    session = session or http.session()
    try:
        r = session.get(API_TERMS_URL, timeout=timeout)
    except Exception as e:  # noqa: BLE001 - the refusal is the answer
        return f"{API_TERMS_URL}: {type(e).__name__}", None
    if r.status_code != 200:
        return f"{API_TERMS_URL}: HTTP {r.status_code}", None
    return f"{API_TERMS_URL}: HTTP 200", page_text(r.text)


def report(key: str, ids: list[str] | None = None, get=None, pause: float = PAUSE) -> dict:
    """Every series' entry, and the ids whose notes or release notes carry terms wording."""
    rows = [read_series(sid, key, get, pause) for sid in (ids or series_ids())]
    flagged = [r["id"] for r in rows if r.get("terms_in_series_notes") or r.get("terms_in_release_notes")]
    return {"source": "FRED API: fred/series and fred/series/release", "series": rows, "with_terms_wording": flagged,
            "errors": {r["id"]: r["error"] for r in rows if "error" in r}}
