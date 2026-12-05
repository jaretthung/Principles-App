"""One HTTP session with retries, timeouts and an honest User-Agent.

API keys go in query parameters (that is how these providers take them), so
this module never logs a URL with its parameters.
"""

from __future__ import annotations

import logging
import time
from typing import Any

import requests

log = logging.getLogger(__name__)
_SESSION: requests.Session | None = None
USER_AGENT = "market-close-analyst/0.1 (personal research tool)"


class SourceError(RuntimeError):
    pass


class ClientError(SourceError):
    """A 4xx answer other than 429: retrying will not change it. `status`: the HTTP status, when known (a reader's
    reason is worded by it, jobs._failed)."""

    def __init__(self, *args, status: int | None = None):
        super().__init__(*args)
        self.status = status


def session() -> requests.Session:
    global _SESSION
    if _SESSION is None:
        s = requests.Session()
        s.headers["User-Agent"] = USER_AGENT
        _SESSION = s
    return _SESSION


def get(url: str, params: dict[str, Any] | None = None, timeout: float = 30, retries: int = 4,
        expect: str = "json", headers: dict | None = None) -> Any:
    """GET with exponential backoff on network errors, 429 and 5xx."""
    delay = 1.0
    last: Exception | None = None
    for attempt in range(retries):
        try:
            r = session().get(url, params=params, timeout=timeout, headers=headers)
            if r.status_code == 429 or r.status_code >= 500:
                raise SourceError(f"{url} answered {r.status_code}")
            if r.status_code >= 400:
                raise ClientError(_scrub(f"{url} answered {r.status_code}: {r.text[:200]}", params),
                                  status=r.status_code)
            if expect == "json":
                return r.json()
            if expect == "bytes":
                return r.content
            return r.text
        except ClientError:
            raise
        except (requests.RequestException, SourceError, ValueError) as e:
            last = e
            log.warning("attempt %d for %s failed: %s", attempt + 1, url, type(e).__name__)
            time.sleep(delay)
            delay *= 2
    raise SourceError(f"{url} failed after {retries} attempts: {_scrub(str(last), params)}")


def _scrub(text: str, params: dict[str, Any] | None) -> str:
    """Network errors quote the full URL, keys and all; blank out every parameter value that could be one."""
    for k, v in (params or {}).items():
        if any(w in k.lower() for w in ("key", "token")) and v and len(str(v)) >= 4:
            text = text.replace(str(v), "***")
    return text
