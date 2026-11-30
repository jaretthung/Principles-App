"""Read-only probe of GDELT's static 15-minute files (the Global Knowledge Graph, GKG 2.1).

The DOC API refuses the runner (HTTP 429 with its rate notice on the first request).
The same data is published as plain files on data.gdeltproject.org, one GKG file
every 15 minutes (96 a day). Before anything is built on them, this answers:
does the runner get the files, how big and slow are they, and can the topics in
gdelt.TOPICS be found in the columns a GKG record has (it carries no article
text: theme codes, names, the URL and, sometimes, the page title)?

Nothing is stored. `mca gdelt` prints the report.
"""

from __future__ import annotations

import hashlib
import io
import re
import time
import zipfile
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

LAST_UPDATE = "http://data.gdeltproject.org/gdeltv2/lastupdate.txt"
FILES_PER_DAY = 96
BASELINE_DAYS = 30            # the news-spike check compares today with the last 30 days
MAX_UNZIPPED = 1 << 30        # a GKG file is tens of MB; refuse anything near a gigabyte

# GKG 2.1 columns (tab-separated, 27 per record), by index.
URL_COL, THEMES, V2THEMES, PERSONS, V2PERSONS, ORGS, V2ORGS, ALLNAMES, EXTRAS = 4, 7, 8, 11, 12, 13, 14, 23, 26
N_COLS = 27
GROUPS = {   # where a topic term can show up in a record
    "themes": (THEMES, V2THEMES),
    "names": (PERSONS, V2PERSONS, ORGS, V2ORGS, ALLNAMES),
    "url": (URL_COL,),
    "title": (EXTRAS,),
}
_TITLE = re.compile(r"<PAGE_TITLE>(.*?)</PAGE_TITLE>", re.DOTALL)
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")


def redact(text: str) -> str:
    """GDELT's notices name a person's address; a probe's printout keeps none."""
    return _EMAIL.sub("<address>", text)


def norm(text: str) -> str:
    """Lowercase words separated by single spaces, padded: ' econ inflation '. Codes and slugs split on _ and -."""
    return " " + " ".join(re.findall(r"[a-z0-9]+", text.lower())) + " "


def topic_terms(query: str) -> list[list[str]]:
    """A gdelt.TOPICS query as alternatives (split on OR), each a list of terms that must all appear.

    '"AI spending" OR "capital expenditure" datacenter' -> [["ai spending"], ["capital expenditure", "datacenter"]]
    """
    q = query.strip().strip("()")
    alts = []
    for alt in re.split(r"\s+OR\s+", q):
        terms = [norm(m.group(1) or m.group(2)).strip() for m in re.finditer(r'"([^"]+)"|(\S+)', alt)]
        if terms := [t for t in terms if t]:
            alts.append(terms)
    return alts


def matches(alts: list[list[str]], text: str) -> bool:
    """Whether normalized `text` satisfies any alternative (every term of it as whole words)."""
    return any(all(f" {t} " in text for t in terms) for terms in alts)


def parse_lastupdate(text: str) -> dict[str, tuple[int, str, str]]:
    """lastupdate.txt: one line per file, 'size md5 url'. Keyed 'export', 'mentions', 'gkg'."""
    out = {}
    for line in text.splitlines():
        parts = line.split()
        if len(parts) != 3 or not parts[0].isdigit():
            continue
        size, md5, url = int(parts[0]), parts[1], parts[2]
        kind = "gkg" if url.endswith(".gkg.csv.zip") else "mentions" if "mentions" in url else "export"
        out[kind] = (size, md5, url)
    return out


@dataclass
class TopicCount:
    any: int = 0
    by_group: dict[str, int] = field(default_factory=dict)
    themes_seen: Counter = field(default_factory=Counter)   # theme codes that hold one of the topic's words


def count_topics(lines: list[str], topics: dict[str, str]) -> tuple[int, dict[str, TopicCount]]:
    """Records read, and per topic how many records match in each column group and anywhere in the record."""
    parsed = {name: topic_terms(q) for name, q in topics.items()}
    words = {name: {w for terms in alts for t in terms for w in t.split()} for name, alts in parsed.items()}
    out = {name: TopicCount(by_group=dict.fromkeys(GROUPS, 0)) for name in topics}
    n = 0
    for line in lines:
        cols = line.split("\t")
        if len(cols) < N_COLS:
            continue
        n += 1
        title = _TITLE.search(cols[EXTRAS])
        texts = {}
        for g, idx in GROUPS.items():
            raw = (title.group(1) if title else "") if g == "title" else " ".join(cols[i] for i in idx)
            texts[g] = norm(raw)
        whole = " ".join(texts.values())
        codes = {c.split(",")[0] for c in cols[THEMES].split(";") if c}
        for name, alts in parsed.items():
            tc = out[name]
            for g, t in texts.items():
                if matches(alts, t):
                    tc.by_group[g] += 1
            if matches(alts, whole):
                tc.any += 1
            for c in codes:
                if words[name] & set(norm(c).split()):
                    tc.themes_seen[c] += 1
    return n, out


EARLIER_SLOTS = 3
_STAMP = re.compile(r"(\d{14})(\.gkg\.csv\.zip)$")


def earlier_slots(url: str, n: int) -> list[str]:
    """The same file's URL for the n 15-minute slots before it (GDELT names files YYYYMMDDHHMMSS)."""
    m = _STAMP.search(url)
    if not m:
        return []
    t = datetime.strptime(m.group(1), "%Y%m%d%H%M%S").replace(tzinfo=UTC)
    return [url[:m.start()] + (t - timedelta(minutes=15 * k)).strftime("%Y%m%d%H%M%S") + m.group(2)
            for k in range(1, n + 1)]


def _status(session, url: str) -> str:
    """HTTP status and listed length of a file, without downloading its body."""
    try:
        r = session.get(url, timeout=60, stream=True)
    except Exception as e:  # noqa: BLE001
        return f"{type(e).__name__}"
    try:
        return f"HTTP {r.status_code}, Content-Length {r.headers.get('Content-Length', '?')}"
    finally:
        getattr(r, "close", lambda: None)()


def probe(session, topics: dict[str, str], out=print, clock=time.monotonic) -> int:
    """Fetch lastupdate.txt and the GKG file it names; print status, sizes, seconds, topic matches, daily cost.
    Returns 0 when the file came back and was read, 1 otherwise."""
    t0 = clock()
    try:
        r = session.get(LAST_UPDATE, timeout=60)
    except Exception as e:  # noqa: BLE001 - a probe reports every failure
        out(f"lastupdate.txt: {type(e).__name__}: {redact(str(e))[:160]}")
        return 1
    out(f"lastupdate.txt: HTTP {r.status_code}, {len(r.content)} bytes, {clock() - t0:.1f}s")
    if r.status_code != 200:
        out(f"  body: {redact(r.text.strip())[:160]!r}")
        return 1
    files = parse_lastupdate(r.text)
    if "gkg" not in files:
        out(f"  no GKG file named: {redact(r.text.strip())[:200]!r}")
        return 1
    for kind in ("export", "mentions"):          # the two other files named: status and size only
        if kind in files:
            out(f"{kind} file: {_status(session, files[kind][2])}")
    size, md5, url = files["gkg"]
    out(f"GKG file: {url.rsplit('/', 1)[-1]} ({size:,} bytes listed)")
    g, dl = None, 0.0
    for i, u in enumerate([url, *earlier_slots(url, EARLIER_SLOTS)]):
        t1 = clock()
        try:
            g = session.get(u, timeout=120)
        except Exception as e:  # noqa: BLE001
            out(f"GKG download {u.rsplit('/', 1)[-1]}: {type(e).__name__}: {redact(str(e))[:160]}")
            return 1
        dl = clock() - t1
        out(f"GKG download {u.rsplit('/', 1)[-1]}: HTTP {g.status_code}, {len(g.content):,} bytes compressed, "
            f"{dl:.1f}s")
        if g.status_code == 200:
            break
        out(f"  body: {redact(g.text.strip())[:160]!r}")
        if g.status_code != 404:                  # a refusal (429, 403, ...) is the answer; a 404 may be one slot
            return 1
        if i == 0:
            out(f"  trying the {EARLIER_SLOTS} slots before it")
    if g is None or g.status_code != 200:
        return 1
    if u == url:
        out(f"  md5 {'matches' if hashlib.md5(g.content).hexdigest() == md5 else 'DOES NOT match'} lastupdate.txt")
    t2 = clock()
    try:
        with zipfile.ZipFile(io.BytesIO(g.content)) as z:
            info = z.infolist()[0]
            if info.file_size > MAX_UNZIPPED:
                out(f"  refused: {info.file_size:,} bytes unzipped is over {MAX_UNZIPPED:,}")
                return 1
            raw = z.read(info)
    except (zipfile.BadZipFile, IndexError) as e:
        out(f"  not a readable zip: {type(e).__name__}")
        return 1
    lines = raw.decode("utf-8", errors="replace").splitlines()
    n, counts = count_topics(lines, topics)
    parse = clock() - t2
    out(f"  {len(raw):,} bytes uncompressed, {len(lines):,} lines, {n:,} GKG records; unzip and match {parse:.1f}s")
    out("topic matches (records; where: themes / names / url / title; theme codes holding a topic word):")
    for name, tc in counts.items():
        g_ = tc.by_group
        top = ", ".join(f"{c} {k}" for c, k in tc.themes_seen.most_common(3)) or "none"
        share = f"{100 * tc.any / n:.2f}%" if n else "n/a"
        out(f"  {name}: {tc.any} ({share}); {g_['themes']} / {g_['names']} / {g_['url']} / {g_['title']}; {top}")
    mb, mb_raw = len(g.content) / 1e6, len(raw) / 1e6
    per_file = dl + parse
    out(f"estimate for {FILES_PER_DAY} files a day, from this one file: {FILES_PER_DAY * mb:,.0f} MB downloaded "
        f"({FILES_PER_DAY * mb_raw:,.0f} MB unzipped, read one file at a time), "
        f"{FILES_PER_DAY * per_file / 60:.1f} minutes ({per_file:.1f}s a file).")
    out(f"a {BASELINE_DAYS}-day baseline once: {BASELINE_DAYS * FILES_PER_DAY:,} files, "
        f"{BASELINE_DAYS * FILES_PER_DAY * mb / 1e3:,.1f} GB, {BASELINE_DAYS * FILES_PER_DAY * per_file / 3600:.1f} hours.")
    return 0
