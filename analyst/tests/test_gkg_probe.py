"""The read-only GDELT static-file probe (mca gdelt): parsing, topic matching, and its report."""

import hashlib
import io
import types
import zipfile

from mca.data import gdelt, gkg_probe


def _record(url="", themes="", names="", title=""):
    cols = [""] * gkg_probe.N_COLS
    cols[gkg_probe.URL_COL] = url
    cols[gkg_probe.THEMES] = themes
    cols[gkg_probe.ALLNAMES] = names
    cols[gkg_probe.EXTRAS] = f"<PAGE_TITLE>{title}</PAGE_TITLE>" if title else ""
    return "\t".join(cols)


LINES = [
    _record("https://x.com/2026/11/30/new-tariffs-on-steel", "TAX_TARIFFS;ECON_TRADE", "Commerce Department,10"),
    _record("https://y.com/a", "ECON_INFLATION;", "Federal Reserve,5;Jerome Powell,40", "Prices climb again"),
    _record("https://z.com/taiwan-drills", "MILITARY;", "Taiwan,3;China,9"),
    "too\tfew\tcolumns",
]


def test_topic_terms_split_on_or_and_keep_phrases():
    assert gkg_probe.topic_terms('"AI spending" OR "capital expenditure" datacenter') == [
        ["ai spending"], ["capital expenditure", "datacenter"]]
    assert gkg_probe.topic_terms("(tariff OR tariffs)") == [["tariff"], ["tariffs"]]
    assert all(gkg_probe.topic_terms(q) for q in gdelt.TOPICS.values())


def test_terms_match_whole_words_in_codes_names_and_slugs():
    n, c = gkg_probe.count_topics(LINES, gdelt.TOPICS)
    assert n == 3                                           # the short line is not a record
    assert c["tariffs"].any == 1 and c["tariffs"].by_group["themes"] == 1 and c["tariffs"].by_group["url"] == 1
    assert c["tariffs"].themes_seen == {"TAX_TARIFFS": 1}
    assert c["federal_reserve"].by_group["names"] == 1 and c["inflation"].by_group["themes"] == 1
    # Every term of an alternative must appear, possibly across columns: Taiwan and China in names, military a theme.
    assert c["taiwan"].any == 1 and c["taiwan"].by_group == {"themes": 0, "names": 0, "url": 0, "title": 0}
    assert c["recession"].any == 0
    assert not gkg_probe.matches([["tariff"]], gkg_probe.norm("TARIFFSTUDY"))   # whole words only


def test_lastupdate_names_the_three_files():
    text = ("150 aa http://data.gdeltproject.org/gdeltv2/20261130120000.export.CSV.zip\n"
            "160 bb http://data.gdeltproject.org/gdeltv2/20261130120000.mentions.CSV.zip\n"
            "170 cc http://data.gdeltproject.org/gdeltv2/20261130120000.gkg.csv.zip\n")
    f = gkg_probe.parse_lastupdate(text)
    assert f["gkg"] == (170, "cc", "http://data.gdeltproject.org/gdeltv2/20261130120000.gkg.csv.zip")
    assert set(f) == {"export", "mentions", "gkg"}


def _zip(lines):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("20261130120000.gkg.csv", "\n".join(lines))
    return buf.getvalue()


def _session(answers):
    sent = []

    def get(url, timeout=None, stream=False):
        sent.append(url)
        code, body = answers.get(url, (404, ""))
        raw = body if isinstance(body, bytes) else body.encode()
        return types.SimpleNamespace(status_code=code, content=raw, text=raw.decode("utf-8", "replace"),
                                     headers={"Content-Length": str(len(raw))})

    return types.SimpleNamespace(get=get), sent


def test_probe_reports_sizes_matches_and_the_daily_cost():
    data = _zip(LINES)
    gkg = "http://data.gdeltproject.org/gdeltv2/20261130120000.gkg.csv.zip"
    s, sent = _session({gkg_probe.LAST_UPDATE: (200, f"{len(data)} {hashlib.md5(data).hexdigest()} {gkg}\n"),
                        gkg: (200, data)})
    lines = []
    ticks = iter(range(0, 100, 2))
    assert gkg_probe.probe(s, gdelt.TOPICS, lines.append, clock=lambda: next(ticks)) == 0
    text = "\n".join(lines)
    assert sent == [gkg_probe.LAST_UPDATE, gkg]                    # two requests, nothing else
    assert "lastupdate.txt: HTTP 200" in text and "gkg.csv.zip: HTTP 200" in text and "md5 matches" in text
    assert "3 GKG records" in text and "tariffs: 1 (33.33%); 1 / 0 / 1 / 0; TAX_TARIFFS 1" in text
    assert "estimate for 96 files a day" in text and "minutes" in text and "2,880 files" in text


def test_probe_stops_on_a_refusal_and_keeps_no_address():
    s, sent = _session({gkg_probe.LAST_UPDATE: (429, "Please limit requests or contact someone@example.org")})
    lines = []
    assert gkg_probe.probe(s, gdelt.TOPICS, lines.append) == 1
    assert sent == [gkg_probe.LAST_UPDATE] and "HTTP 429" in lines[0]
    assert "@" not in "\n".join(lines) and "<address>" in "\n".join(lines)


def test_a_missing_slot_falls_back_to_the_ones_before_it():
    """The runner got 404 for the file lastupdate.txt named; the probe then tries the three slots before it."""
    data = _zip(LINES)
    base = "http://data.gdeltproject.org/gdeltv2/"
    named, before = base + "20261130020000.gkg.csv.zip", base + "20261130013000.gkg.csv.zip"
    assert gkg_probe.earlier_slots(named, 3) == [base + "20261130014500.gkg.csv.zip", before,
                                                 base + "20261130011500.gkg.csv.zip"]
    export = base + "20261130020000.export.CSV.zip"
    s, sent = _session({gkg_probe.LAST_UPDATE: (200, f"9 aa {export}\n10 bb {named}\n"), export: (200, "x" * 9),
                        before: (200, data)})
    lines = []
    assert gkg_probe.probe(s, gdelt.TOPICS, lines.append) == 0
    text = "\n".join(lines)
    assert sent == [gkg_probe.LAST_UPDATE, export, named, base + "20261130014500.gkg.csv.zip", before]
    assert "export file: HTTP 200, Content-Length 9" in text and "trying the 3 slots before it" in text
    assert "md5" not in text and "3 GKG records" in text      # the md5 listed is for the named file only


def test_a_refusal_of_the_file_is_not_retried():
    named = "http://data.gdeltproject.org/gdeltv2/20261130020000.gkg.csv.zip"
    s, sent = _session({gkg_probe.LAST_UPDATE: (200, f"10 bb {named}\n"), named: (403, "Forbidden")})
    assert gkg_probe.probe(s, gdelt.TOPICS, lambda _: None) == 1
    assert sent == [gkg_probe.LAST_UPDATE, named]
