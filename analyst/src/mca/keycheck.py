"""`mca check`: does each key work, and does the plan behind it cover what the job needs?

One cheap request per feature. Keys are never printed: every message is
scrubbed of the key values before it is shown.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Callable

from .config import Settings
from .data import eodhd, finnhub, fred, http, tiingo

TABLES = [
    "instruments", "prices_daily", "prices_intraday", "macro_series", "calendar_events",
    "daily_features", "anomalies", "hypotheses", "analog_sets", "sources", "briefs",
    "episodes", "relationships", "event_reactions",
    "journal", "principles", "principle_versions", "principle_tests", "predictions", "agent_messages",
]


def scrub(text: str, secrets: list[str | None]) -> str:
    for s in secrets:
        if s and len(s) >= 4:
            text = text.replace(s, "***")
    return text


def _eodhd(key: str) -> list[tuple[str, bool, str]]:
    today = _today()
    out = []
    user = http.get(f"{eodhd.BASE}/user", {"api_token": key, "fmt": "json"}, retries=2)
    # Only the plan and usage: the answer also holds the account's name and email.
    out.append(("EODHD key", True, f"plan: {user.get('subscriptionType', '?')}, "
                f"{user.get('apiRequests', '?')} of {user.get('dailyRateLimit', '?')} calls used today"))

    def feature(name: str, fn: Callable[[], str]):
        try:
            out.append((name, True, fn()))
        except http.ClientError as e:
            out.append((name, False, f"refused ({_status(e)}); the plan may not include it"))
        except Exception as e:  # noqa: BLE001 - report every failure, keep going
            out.append((name, False, f"{type(e).__name__}: {e}"))

    hist = eodhd.history("SPY.US", key, start=today - timedelta(days=14))
    last = hist.index[-1].date() if len(hist) else None
    out.append(("EODHD daily history", len(hist) > 0, f"SPY: {len(hist)} days, last {last}"))
    if last:
        feature("EODHD bulk day (daily job)", lambda: f"{len(eodhd.bulk_last_day(key, last, symbols=['SPY', 'QQQ']))} rows for {last}")
        feature("EODHD intraday (event reactions)", lambda: f"{len(eodhd.intraday('SPY.US', key, last))} 5-minute bars for {last}")
    feature("EODHD news (Phase 2)", lambda: f"{len(eodhd.news('SPY.US', key, today - timedelta(days=7), today, limit=3))} headlines")
    return out


def _status(e: Exception) -> str:
    msg = str(e)
    return msg.split("answered ")[1][:3] if "answered " in msg else type(e).__name__


def _fred(key: str):
    s = fred.series("DGS10", key, start=_today() - timedelta(days=14))
    s = s.dropna()
    return [("FRED", len(s) > 0, f"10-year yield: {len(s)} days, last {s.index[-1].date()} at {s.iloc[-1]:.2f}%" if len(s) else "no data")]


def _finnhub(key: str):
    t = _today()
    df = finnhub.earnings(key, t, t + timedelta(days=7))
    return [("Finnhub", True, f"{len(df)} earnings dates in the next 7 days")]


SPECIAL = "the password has a character (such as @ / [ ]) that breaks the address"
FIX = "reset the database password in Supabase to letters and digits only, then update the secret"


def url_parts(url: str) -> tuple[str | None, str | None]:
    """(host, password) exactly as the Postgres driver will read them; (None, None) if it cannot."""
    from psycopg.conninfo import conninfo_to_dict

    try:
        d = conninfo_to_dict(url)
    except Exception:  # noqa: BLE001 - a malformed address must not crash the check
        return None, None
    return d.get("host"), d.get("password")


def url_problem(url: str) -> str | None:
    """Plain-English reason a connection string will not work. Never quotes any part of it:
    when the address is mangled, the "host" the driver sees can be a piece of the password."""
    host, password = url_parts(url)
    if host is None and password is None and "://" in url:
        return f"the address cannot be read: {SPECIAL}; {FIX}"
    if password == "[YOUR-PASSWORD]":
        return "still has Supabase's placeholder [YOUR-PASSWORD]; put your database password in its place"
    if password and password.startswith("[") and password.endswith("]"):
        return "the password is still wrapped in the [ ] from Supabase's template; remove the two brackets"
    if "supabase" in url:
        if host and host.startswith("db.") and host.endswith(".supabase.co"):
            return ("direct address (IPv6 only); GitHub runners need the session pooler address, "
                    "*.pooler.supabase.com port 5432")
        if not host or not host.endswith(".pooler.supabase.com") or "@" in host:
            return f"the server name is not read as *.pooler.supabase.com: {SPECIAL}; {FIX}"
    return None


# Connection errors quote the server name, which for a mangled address is a piece
# of the password, so only these summaries are ever shown.
CONNECT_ERRORS = [
    ("password authentication failed", "wrong password (or user name: the pooler wants postgres.<project-ref>)"),
    ("tenant or user not found", "user name not recognised: the pooler wants postgres.<project-ref>"),
    ("resolve host", "server name not found"),
    ("timeout", "timed out reaching the server"),
    ("connection refused", "the server refused the connection (check the port: 5432 for the session pooler)"),
    ("ssl", "a TLS problem setting up the connection"),
]


def connect_error(e: Exception) -> str:
    msg = str(e).lower()
    for needle, said in CONNECT_ERRORS:
        if needle in msg:
            return said
    return f"connection failed ({type(e).__name__}; details withheld because they can quote the password)"


def _tiingo(key: str):
    s = tiingo.history("SPY", key, _today() - timedelta(days=14))
    return [("Tiingo (verify's second source)", len(s) > 0, f"SPY: {len(s)} days, last {s.index[-1].date()}" if len(s) else "no data")]


def _database(url: str):
    import psycopg

    out = []
    problem = url_problem(url)
    if problem:
        out.append(("Database address", False, problem))
        if "direct address" not in problem:
            return out
    try:
        c = psycopg.connect(url, connect_timeout=15)
    except psycopg.Error as e:
        out.append(("Database", False, f"could not connect: {connect_error(e)}"))
        return out
    with c:
        user = c.execute("select current_user").fetchone()[0]
        found = c.execute("select count(*) from unnest(%s::text[]) t where to_regclass('public.' || t) is not null",
                          (TABLES,)).fetchone()[0]
        n = c.execute("select count(*) from instruments").fetchone()[0] if found else 0
        can_write = c.execute("select has_table_privilege('prices_daily', 'insert')").fetchone()[0] if found else False
    out.append(("Database", found == len(TABLES) and can_write,
                f"connected as {user.split('.')[0]}; {found} of {len(TABLES)} tables; "
                f"{'can' if can_write else 'cannot'} write prices; {n} instruments stored"))
    return out


def _today():
    from .jobs import today_et

    return today_et()


def run(s: Settings, log_fn=print) -> int:
    secrets = [s.eodhd_key, s.fred_key, s.finnhub_key, s.tiingo_key, s.database_url]
    if s.database_url:
        secrets.append(url_parts(s.database_url)[1])
    checks = [("EODHD_API_KEY", s.eodhd_key, _eodhd), ("FRED_API_KEY", s.fred_key, _fred),
              ("FINNHUB_API_KEY", s.finnhub_key, _finnhub), ("TIINGO_API_KEY", s.tiingo_key, _tiingo),
              ("DATABASE_URL", s.database_url, _database)]
    rows: list[tuple[str, bool, str]] = []
    for name, value, fn in checks:
        if not value:
            rows.append((name, False, "not set"))
            continue
        try:
            rows.extend(fn(value))
        except http.ClientError as e:
            rows.append((name, False, f"refused ({_status(e)}): the key is probably wrong"))
        except Exception as e:  # noqa: BLE001
            rows.append((name, False, f"{type(e).__name__}: {e}"))
    width = max(len(r[0]) for r in rows)
    for name, ok, detail in rows:
        log_fn(f"{'PASS' if ok else 'FAIL'}  {name:<{width}}  {scrub(detail, secrets)}")
    bad = [r for r in rows if not r[1]]
    log_fn(f"\n{len(rows) - len(bad)} of {len(rows)} passed")
    return 1 if bad else 0
