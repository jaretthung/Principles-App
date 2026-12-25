"""The parts of a read page that stand behind one sentence, cut by code from the page's running text.

A page as the fetch tool gives it is menus, headlines, captions and prose in one text. Only its prose counts:
sentences that end as sentences do, side by side, in a stretch with RUN of LONG_WORDS words or more in a row. A list
of links, a cookie notice or the first lines of a paid article has no such stretch and gives nothing.

Two sentences side by side are neighbours only when both are long and stand in one such run: in running text the next
sentence goes on about the same thing; in a list the next line is about something else. That is the rule for what may
lend a figure its subject. What is SHOWN, to the check and to the writer, also takes the sentence before and after on
the same line of the page, however short: "That was wrong." must be seen.

For a sentence, each prose sentence is scored by the figures, names and content words the two share (`Terms`); the
best PER_PAGE of a page, ties by position, are taken with what stands before and after each, so that a "but" or a
"not" next door is seen. A cut is a passage when it holds one of the sentence's names or figures, or when one page
sentence shares two different words with it: a content word and one more, which may be a MARKET word ("Oil prices rose
overnight."; "Exports from China grew" on a page that prints "Chinese exports grew"). MARKET words alone are never
enough: they are on every page. This only brings a sentence to the check; the figure rule is its own.

  figure        a typed number (numbers.tokens: digits, sign and unit exactly)
  name          a word or abbreviation of two letters or more with a capital, unless COMMON; the draft sentence's first
                word only when it is an abbreviation or the page prints it with a capital inside a sentence
  content word  four letters or more, or oil or gas, unless COMMON; a plural's s is dropped

`states_figure` is the figures rule: the page sentence that holds the figure, or its neighbour, must also share a
name or a content word with the draft sentence. A figure that a long page happens to hold about something else is not
the sentence's figure.

What this cannot see is whether the page itself is right: a page that states something false supports a false
sentence. The independent check reads what is cut here; nothing here says a sentence is supported.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import cached_property

from . import numbers as N
from . import pages

LONG_WORDS = 8              # words of a long sentence, as pages.prose counts them
RUN = 3                     # long sentences in a row that make a stretch of prose
PER_PAGE = 3                # page sentences taken for one draft sentence
PER_SENTENCE = 6            # passages for one draft sentence, over all its pages
PASSAGE_CHARS = 1200
EXCERPT_CHARS = 4000        # what the writer sees of one page

_WORD = re.compile(r"[A-Za-z][A-Za-z0-9.&'’-]*")
_FINISHED = re.compile(r"[.!?][\"”’')\]]*$")
# Words any market page holds: sharing one says nothing about the subject. Single, as `_stem` leaves them.
COMMON = frozenset("""
    about above according across after again against ahead also although amid among analyst another around back
    because become been before began being below between beyond billion both chart climb climbed close closed closing
    come company compared could data date day decline declined decrease decreased did does down drop dropped during
    each early earlier economist edge edged end ended even ever every expect expected fall fallen fell figure finance
    financial first five four friday from further gain gained given gives group growth half have here high higher hour
    however include including increase increased index into investor january february march april may june july august
    september october november december jump jumped just last late later latest least less level like little long look
    lose lost low lower made make many market million minute monday month monthly more morning most move moved much
    near nearly network never next night nine number only other others over overnight pace part past percent percentage
    point previous price quarter quarterly rate rather reach reached read remain remained report reported reporting
    result rise risen rising rose said same saturday saw say second seen session seven several share show showed shown
    since slid slip slipped some statement still stock such sunday take than that their them then there these they
    third this those thousand three through thursday time today told total trade traded trader trading trillion
    tuesday under until update updated very was wednesday week weekly well were what when where whether which while
    will with within without would year yearly yesterday your
    america american state street united wall
""".split())
# Those of them that say what a market did. With a content word they tell a page's sentence from its others.
MARKET = frozenset("""
    chart climb climbed close closed decline declined decrease decreased drop dropped edged fall fallen fell gain gained
    growth high higher increase increased investor jump jumped lose lost lower market overnight price rate rise risen
    rising rose share slid slip slipped stock trade traded trader trading
""".split())
_COMMON_NAMES = COMMON | {"us", "usa", "the", "it", "in", "on", "at", "an", "as", "by", "of", "to", "or", "if", "he",
                          "she", "we", "and", "but", "for", "its", "his", "her", "not", "no", "am", "pm", "et", "mr",
                          "ms", "dr", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov",
                          "dec", "mon", "tue", "wed", "thu", "fri", "sat", "sun", "bp", "bps", "pct"}


def _stem(word: str) -> str:
    w = re.sub(r"['’]s?$", "", word.lower().rstrip(".-&'’")).replace(".", "")
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    return w[:-1] if len(w) > 4 and w.endswith("s") and not w.endswith("ss") else w


def _abbreviation(word: str) -> bool:
    letters = re.sub(r"[^A-Za-z]", "", re.sub(r"['’]s$", "", word))
    return len(letters) >= 2 and letters.isupper()


def _capitals(text: str) -> list[tuple[str, bool]]:
    """(stem, whether it stands inside the sentence or is an abbreviation) of each word with a capital that may be a
    name. "Federal Reserve" is read as "Fed": pages print both."""
    out = []
    text = re.sub(r"\bFederal Reserve\b", "Fed", text)
    for i, m in enumerate(_WORD.finditer(text)):
        w, s = m.group(0), _stem(m.group(0))
        if w[0].isupper() and len(s) >= 2 and s not in _COMMON_NAMES:
            out.append((s, i > 0 or _abbreviation(w)))
    return out


def _content(text: str) -> frozenset[str]:
    return frozenset(s for m in _WORD.finditer(text) if (s := _stem(m.group(0))) not in COMMON
                     and (len(s) >= 4 or s in ("oil", "gas")))


def _market(text: str) -> frozenset[str]:
    return frozenset(s for m in _WORD.finditer(text) if (s := _stem(m.group(0))) in MARKET)


@dataclass(frozen=True)
class Terms:
    """What a sentence can share with a page: its figures, names, content words and MARKET words."""

    figures: frozenset
    names: frozenset[str]
    words: frozenset[str]
    market: frozenset[str]

    def same_subject(self, other: Terms) -> bool:
        """A shared content word and one more shared word, which may be a MARKET word."""
        words = len(self.words & other.words)
        return words > 0 and words + len(self.market & other.market) >= 2


@dataclass(frozen=True)
class Page:
    """One page's text as the tool gave it, and its prose."""

    text: str

    @cached_property
    def stretches(self) -> list[list[tuple[int, str]]]:
        """The prose: stretches of (where it begins, the sentence), in the page's order. The last sentence of a line
        that goes on from one may lack its stop."""
        out: list[list[tuple[int, str]]] = []
        run: list[tuple[int, str]] = []
        for at, s in [*pages.sentences(self.text), (len(self.text), "")]:
            goes_on = bool(run and s) and self._same_line(run[-1], at)
            if (_FINISHED.search(s) or goes_on) and len(s) <= PASSAGE_CHARS:
                run.append((at, s))
                continue
            long = "".join("x" if len(t.split()) >= LONG_WORDS else "." for _, t in run)
            if "x" * RUN in long:
                out.append(run)
            run = []
        return out

    def _same_line(self, one: tuple[int, str], at: int) -> bool:
        return "\n" not in self.text[one[0] + len(one[1]):at]

    @cached_property
    def _prose(self) -> list[tuple[int, int, str, Terms]]:
        """(stretch, place in it, the sentence, what it holds) for each prose sentence."""
        return [(k, i, s, Terms(frozenset(N.tokens(s)), frozenset(w for w, _ in _capitals(s)), _content(s),
                             _market(s)))
                for k, st in enumerate(self.stretches) for i, (_, s) in enumerate(st)]

    @cached_property
    def _names_inside(self) -> frozenset[str]:
        return frozenset(w for st in self.stretches for _, s in st for w, inside in _capitals(s) if inside)

    @property
    def has_prose(self) -> bool:
        return bool(self.stretches)

    def terms(self, sentence: str) -> Terms:
        """A draft sentence's terms, read against this page (its first word may be a name here)."""
        names = frozenset(w for w, inside in _capitals(sentence) if inside or w in self._names_inside)
        return Terms(frozenset(N.tokens(sentence)), names, _content(sentence), _market(sentence))

    @cached_property
    def _run_of(self) -> list[list[int | None]]:
        """For each stretch, the run each sentence stands in (where the run begins), or None outside every run."""
        out = []
        for st in self.stretches:
            long = [len(s.split()) >= LONG_WORDS for _, s in st]
            runs: list[int | None] = [None] * len(st)
            i = 0
            while i < len(st):
                j = i
                while j < len(st) and long[j]:
                    j += 1
                if j - i >= RUN:
                    runs[i:j] = [i] * (j - i)
                i = max(j, i + 1)
            out.append(runs)
        return out

    def _near(self, k: int, i: int) -> list[int]:
        """The sentence's own place, and its neighbours'."""
        run = self._run_of[k]
        return [j for j in (i - 1, i, i + 1)
                if j == i or (0 <= j < len(run) and run[i] is not None and run[i] == run[j])]

    def _around(self, k: int, i: int) -> list[int]:
        """What is shown with a sentence: itself, its neighbours, and what stands before and after it on its line."""
        st, near = self.stretches[k], self._near(k, i)
        return [j for j in (i - 1, i, i + 1)
                if j in near or (0 <= j < len(st) and self._same_line(st[min(i, j)], st[max(i, j)][0]))]

    def _raw(self, k: int, first: int, last: int) -> str:
        """Sentences `first` to `last` of a stretch as the page prints them, on one line."""
        st = self.stretches[k]
        return " ".join(self.text[st[first][0]:st[last][0] + len(st[last][1])].split()) if first <= last else ""

    def _cut(self, k: int, i: int) -> str:
        """The sentence at `i` with what is around it. Over PASSAGE_CHARS, it stays whole and the others give their
        nearest ends."""
        first, last = self._around(k, i)[0], self._around(k, i)[-1]
        whole = self._raw(k, first, last)
        if len(whole) <= PASSAGE_CHARS:
            return whole
        mid, before, after = self._raw(k, i, i), self._raw(k, first, i - 1), self._raw(k, i + 1, last)
        room = max((PASSAGE_CHARS - len(mid)) // 2 - 3, 0)
        if len(before) > room:
            before = "\u2026 " + before[len(before) - room:] if room else ""
        if len(after) > room:
            after = after[:room] + " \u2026" if room else ""
        return " ".join(x for x in (before, mid, after) if x)[:PASSAGE_CHARS]

    def _ranked(self, t: Terms) -> list[tuple[int, int]]:
        """(stretch, place) of each prose sentence whose cut is a passage (the module docstring), the best first."""
        held = {(k, i): x for k, i, _, x in self._prose}
        figures = {f for f in t.figures if f[0] != "date"}
        scored = []
        for k, i, _, x in self._prose:
            score = 3 * len(t.figures & x.figures) + 2 * len(t.names & x.names) + len(t.words & x.words)
            if score and (t.same_subject(x) or any(figures & held[k, j].figures or t.names & held[k, j].names
                                             for j in self._near(k, i))):
                scored.append((-score, k, i))
        return [(k, i) for _, k, i in sorted(scored)]

    def passages(self, sentence: str) -> list[str]:
        """At most PER_PAGE cuts for one draft sentence, the best first. Empty: the page says nothing about it."""
        out: list[str] = []
        for k, i in self._ranked(self.terms(sentence))[:PER_PAGE]:
            cut = self._cut(k, i)
            if cut not in out:
                out.append(cut)
        return out

    def states_figure(self, sentence: str, figure: tuple) -> bool:
        t = self.terms(sentence)
        held = {(k, i): x for k, i, _, x in self._prose}
        return any(figure in x.figures and any(t.names & held[k, j].names or t.words & held[k, j].words
                                               for j in self._near(k, i)) for k, i, _, x in self._prose)

    def prose_text(self) -> list[str]:
        """Each stretch as one text: where a quotation must stand word for word."""
        return [self._raw(k, 0, len(st) - 1) for k, st in enumerate(self.stretches)]

    def excerpt(self, notes: str) -> str:
        """What the writer sees: the cuts nearest to the notes, in the page's order, up to EXCERPT_CHARS; the prose
        from its beginning when the notes share no name or figure with it."""
        names = frozenset(w for s in pages.sentences(notes) for w, inside in _capitals(s[1])
                          if inside or w in self._names_inside)
        t = Terms(frozenset(N.tokens(notes)), names, _content(notes), _market(notes))
        ranked = [(k, self._around(k, i)) for k, i in self._ranked(t)]
        if not ranked:
            ranked = [(k, [i]) for k, st in enumerate(self.stretches) for i in range(len(st))]
        taken: set[tuple[int, int]] = set()
        size = 0
        for k, places in ranked:
            new = [j for j in places if (k, j) not in taken]
            more = sum(len(self.stretches[k][j][1]) + 1 for j in new)
            if size + more > EXCERPT_CHARS:
                break
            taken |= {(k, j) for j in new}
            size += more
        out: list[str] = []
        for k, st in enumerate(self.stretches):
            for i, (_, s) in enumerate(st):
                if (k, i) in taken:
                    out.append(("" if not out else " " if (k, i - 1) in taken else "\n") + s)
        return "".join(out)


def for_sentence(sentence: str, read: list[Page], limit: int = PER_SENTENCE) -> list[str]:
    """The passages for one draft sentence from the pages it cites: each page's best first, then each one's second,
    so that no page is crowded out."""
    each = [p.passages(sentence) for p in read]
    out: list[str] = []
    for i in range(PER_PAGE):
        for cuts in each:
            if i < len(cuts) and cuts[i] not in out:
                out.append(cuts[i])
    return out[:limit]
