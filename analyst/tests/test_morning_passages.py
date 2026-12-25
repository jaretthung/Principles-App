"""mca.morning.passages: what code cuts from a page for a sentence. The pages are written here in the shapes the paid
probe met (2026-12-25): menus first, prose after some thousand characters, and one page of long lines that is no
prose at all."""

from __future__ import annotations

import time

import pytest
from mca.morning import numbers as N
from mca.morning import pages
from mca.morning import passages as P

PROSE = ("Governor Smith said on Tuesday that inflation was 2.9% in October, above the goal. "
         "The committee will meet again in two weeks and has said little about its plans. "
         "Smith did not say that rates would be cut at that meeting, whatever markets think. "
         "But she reversed herself at dinner and called a cut in rates likely after all. "
         "The dinner was held in Chicago and lasted for about three hours in all.")
MENU = "\n".join(f"Section {i}\nAll the latest from our desk {i}\nSign in" for i in range(120)) + "\n"
FIG = next(iter(N.tokens("2.9%")))


def test_prose_is_found_after_thousands_of_characters_of_menu():
    page = P.Page(MENU + PROSE)
    assert len(MENU) > 4400 and page.stretches[0][0][0] == len(MENU)
    [cut, *_] = page.passages("Smith said inflation was 2.9% in October.")
    assert cut.startswith("Governor Smith said on Tuesday") and "Section" not in cut
    assert page.excerpt("Smith on inflation").startswith("Governor Smith") and "Sign in" not in page.excerpt("")


def test_long_lines_that_are_never_three_in_a_row_are_not_prose():
    """The probe's third page: 21,291 characters, seven long sentences, no run of three."""
    long = "Governor Smith said that inflation was 2.9% in October and little else."
    text = MENU * 4 + (f"{long}\n{long}\n" + "Read more\nShare\n" * 40) * 3 + long
    page = P.Page(text)
    assert len(text) > 20_000 and text.count(long) == 7
    assert not page.has_prose and page.passages(long) == [] and page.excerpt(long) == "" and page.prose_text() == []
    assert not page.states_figure(long, FIG)


def test_headlines_without_an_end_are_not_prose_and_not_neighbours():
    heads = "\n".join(f"Governor Smith warns markets again about inflation risk in part {i}" for i in range(9))
    assert not P.Page(heads).has_prose
    first = P.Page(heads + "\n" + PROSE).passages("Smith on inflation in October 2.9%")[0]
    assert "warns" not in first


@pytest.mark.parametrize("draft, seen", [
    ("Smith said rates would be cut at the meeting.", "did not say that rates would be cut"),      # its own sentence
    ("Smith did not say that rates would be cut.", "But she reversed herself at dinner"),          # the next one
])
def test_the_opposite_meaning_is_in_what_the_check_reads(draft, seen):
    assert any(seen in cut for cut in P.Page(MENU + PROSE).passages(draft))


FILL = " The committee will meet again in two weeks and has said little about its plans."


@pytest.mark.parametrize("gap", ["\n", "\n\n"])
def test_a_correction_in_a_paragraph_of_its_own_is_shown(gap):
    said = "Fed Governor Smith said on Tuesday that inflation was 2.9% in October."
    page = P.Page(f"{MENU}{FILL}{FILL}{FILL}{gap}{said}{gap}That was wrong.{gap}Menu")
    assert page.passages("Governor Smith said inflation was 2.9%.")[0].endswith("in October. That was wrong.")
    assert "in October. That was wrong." in page.excerpt("Governor Smith on inflation")


@pytest.mark.parametrize("after", ["That was wrong.", "It denied this.", "That was wrong"])
def test_a_short_correction_on_the_same_line_is_shown(after):
    said = "Fed Governor Smith said on Tuesday that inflation was 2.9% in October."
    page = P.Page(f"{MENU}{FILL}{FILL}{FILL} {said} {after}" + "\nMenu")
    assert page.passages("Governor Smith said inflation was 2.9%.")[0].endswith(f"in October. {after}")
    assert f"in October. {after}" in page.excerpt("Governor Smith on inflation")
    before = P.Page(f"{FILL}{FILL}{FILL} {after.rstrip('.')}. {said}")
    assert f"{after.rstrip('.')}. {said}" in before.passages("Governor Smith said inflation was 2.9%.")[0]


def test_a_short_sentence_beside_it_still_lends_a_figure_no_subject():
    page = P.Page(f"{FILL}{FILL}{FILL} Oil prices fell. The ten-year yield ended the day at 2.9% there.")
    assert "Oil prices fell. The ten-year" in page.passages("The yield was 2.9%.")[0]
    assert not page.states_figure("Oil was 2.9%.", FIG)


def test_the_fed_and_the_federal_reserve_are_one_name():
    text = "The Federal Reserve left its plans as they were at the meeting in October."
    assert P.Page(text + FILL + FILL).passages("Two Fed officials spoke.")
    assert P.Page(text.replace("Federal Reserve", "Fed") + FILL + FILL).passages("The Federal Reserve met.")
    assert P.Page(text.replace("Federal Reserve", "Federal Aviation office") + FILL + FILL).passages(
        "Two Fed officials spoke.") == []


def test_a_figure_about_something_else_is_not_the_sentences_figure():
    text = ("Governor Smith spoke at a dinner in Chicago on the outlook for the winter. "
            "She took no questions and left the hall soon after the speech was over. "
            "The hall itself was built by a grain merchant and is open to visitors. "
            "Tickets to its museum cost 2.9 percent more than they did in the spring. "
            "Children enter the museum for free on the first Sunday of each month.")
    page = P.Page(text)
    assert page.passages("Governor Smith said inflation was 2.9 percent.")
    assert not page.states_figure("Governor Smith said inflation was 2.9 percent.", FIG)
    assert page.states_figure("Museum tickets cost 2.9 percent more.", FIG)
    assert P.Page(PROSE).states_figure("Governor Smith said inflation was 2.9 percent.", FIG)
    assert not P.Page(PROSE).states_figure("Governor Smith said inflation was 2.8 percent.",
                                           next(iter(N.tokens("2.8 percent"))))


OIL, YIELD = "Oil prices fell a little on Tuesday.", "The ten-year yield ended the day at 2.9%."


def test_a_line_of_a_list_lends_nothing_to_the_next_line_and_running_prose_does():
    """The reviewer's pair: an oil line directly above a yield line must not make the yield's figure oil's. The check
    is shown the line, as it is shown a correction that stands alone."""
    draft = "Oil rose 2.9%."
    listed = P.Page(f"{PROSE}\n{OIL}\n{YIELD}\nGold was flat.")
    assert len(OIL.split()) < P.LONG_WORDS <= len(YIELD.split())
    assert not listed.states_figure(draft, FIG) and listed.states_figure("The yield was 2.9%.", FIG)
    assert f"{OIL} {YIELD} Gold was flat." in listed.passages("The yield was 2.9%.")
    prose = P.Page("Oil prices fell a little on Tuesday as tankers arrived in the port. "
                   "The day's drop came to 2.9% by the time the market had closed. "
                   "Dealers said that they had seen it coming for more than a week.")
    assert prose.states_figure(draft, FIG)
    assert prose.passages("Oil was down 2.9%.")[0].startswith("Oil prices fell a little")


OILS = ("Oil prices rose after a storm shut two export terminals on the coast. "
        "Crews on both sides of the water had waited nine days for the weather. "
        "The terminals are planned to open again when the wind has gone down.")
EGGS = ("Egg prices rose at the market in town as the holiday came near. "
        "Shoppers stood in line from early on and many of them went home without any. "
        "The farm that sends most of them had lost a good part of its flock.")


def test_a_true_sentence_with_no_name_and_no_figure_has_its_passage():
    s = "Oil prices rose overnight."
    assert P.Page(OILS).terms(s).names == P.Page(OILS).terms(s).figures == set()
    assert P.Page(OILS).passages(s)[0].startswith("Oil prices rose after a storm")
    assert P.Page(OILS).passages("Two export terminals were shut by the weather.")


@pytest.mark.parametrize("sentence", ["Oil prices rose overnight.", "Share prices rose at the market."])
def test_market_words_alone_make_no_passage(sentence):
    """The page's sentence shares "prices rose" (and "market") with both, and is about eggs."""
    page = P.Page(EGGS)
    mine, eggs = page.terms(sentence), page._prose[0][3]
    assert len(mine.market & eggs.market) >= 2 and not mine.same_subject(eggs) and page.passages(sentence) == []


def test_a_name_printed_in_another_form_does_not_hide_the_page():
    """Finding is not judging: the check gets the passage and says whether the page says it (test_morning_read)."""
    china = ("Chinese exports grew for a third month in a row in November. " + FILL + FILL)
    assert P.Page(china).passages("Exports from China grew in November.")
    assert P.Page(OILS).passages("Oil prices rose, said OPEC.")


def test_a_figure_that_is_not_in_the_page_is_refused_by_its_own_rule():
    page = P.Page(OILS)
    assert page.passages("Oil prices rose 2.9%.") and not page.states_figure("Oil prices rose 2.9%.", FIG)
    assert not page.states_figure("Oil prices rose on Dec. 24.", next(iter(N.tokens("Dec. 24"))))


def test_the_two_words_stand_in_one_sentence_of_the_page():
    text = OILS.replace("Oil prices rose after", "Prices rose after").replace("Crews on", "Oil crews on")
    assert P.Page(text).passages("Oil prices rose overnight.") == []


def test_the_opposite_direction_is_a_passage_too():
    """Finding is not judging: the check gets it and says no (test_morning_read)."""
    assert P.Page(OILS.replace("rose", "fell")).passages("Oil prices rose overnight.")


def test_one_content_word_alone_makes_no_passage():
    assert P.Page(OILS).passages("The coast was quiet.") == [] and P.Page(OILS).passages("Oil was discussed.") == []


def test_every_market_word_is_a_common_one():
    assert P.MARKET < P.COMMON
    for w in ("market", "stocks", "shares", "prices", "investors", "traders", "overnight", "rose", "fell"):
        assert P._stem(w) in P.MARKET


def test_two_long_lines_that_are_not_three_in_a_row_are_no_neighbours():
    oil, yields = "Oil prices fell a little on Tuesday in New York.", "The ten-year yield ended the day at 2.9% there."
    assert min(len(oil.split()), len(yields.split())) >= P.LONG_WORDS
    page = P.Page(f"{PROSE}\nGold was flat.\n{oil}\n{yields}\nCopper was flat.")
    assert len(page.stretches) == 1 and not page.states_figure("Oil rose 2.9%.", FIG)


@pytest.mark.parametrize("sentence", ["Stocks rose on Tuesday in the United States.", "Prices were higher in October.",
                                      "It said so.", "The report was about widgets."])
def test_words_any_market_page_holds_make_no_passage(sentence):
    assert P.Page(PROSE).passages(sentence) == []


def test_the_first_word_is_a_name_only_when_the_page_says_so():
    page = P.Page(PROSE)
    assert page.terms("Chicago hosted it.").names == {"chicago"}        # printed with a capital inside a sentence
    assert page.terms("Bakers hosted it.").names == set()
    assert page.terms("OPEC hosted it.").names == {"opec"}
    # so a name that begins every sentence it is in, on the page and in the draft, is one word like any other
    only_first = P.Page("Acme opened a plant near the river in autumn. Acme hired many people there. " + PROSE)
    assert only_first.passages("Acme went away.") == [] and only_first.passages("At Acme all went away.")
    assert only_first.passages("Acme opened a plant.")                 # two words shared


def test_oil_and_gas_are_content_words():
    text = ("Tankers carried the oil north through the strait before the storm came in. "
            "Crews on both sides of the water had waited nine days for the weather. "
            "Output of 4.5 million barrels is planned for the spring by the producers.")
    assert P.Page(text).terms("Oil and gas fell.").words == {"oil", "gas"}


def test_a_dot_inside_a_sentence_does_not_end_it():
    s = ["The U.S. economy grew by 2.9% on Sept. 18, said Mr. Smith of Acme Inc. in a note.",
         "He and J. Birch had seen \u201cno sign of a slowdown at all.\u201d", "The two will speak again."]
    assert [x for _, x in pages.sentences(" ".join(s) + "\nMenu\n")] == [s[0], s[1][:-1], s[2], "Menu"]


@pytest.mark.parametrize("text", [")" * 40_000 + '"' * 40_000 + " " * 40_000 + "x", ". " * 60_000, "\n \n" * 40_000,
                                  "a-" * 50_000 + " Aa" * 20_000, "2.9% " * 25_000, "Smith said so. " * 8_000])
def test_a_page_made_to_be_slow_is_not(text):
    t0 = time.process_time()
    page = P.Page(text)
    page.passages("Governor Smith said 2.9%."), page.excerpt("Smith"), page.states_figure("Smith said 2.9%.", FIG)
    assert time.process_time() - t0 < 5


def test_the_best_three_go_first_and_ties_go_by_place():
    one = "In the autumn Acme opened a plant near the river for that year. "
    fill = "Nobody at the office had time to answer questions about any of it. " * 3
    page = P.Page((one + fill) * 5 + "In the autumn Acme opened a plant near the river with Birch. " + fill)
    cuts = page._ranked(page.terms("Acme and Birch opened a plant."))
    assert cuts == [(0, 20), (0, 0), (0, 4), (0, 8), (0, 12), (0, 16)]
    assert "Birch" in page.passages("Acme and Birch opened a plant.")[0]


def test_a_sentence_gets_six_passages_in_all_and_each_page_its_best_first():
    def page(name):
        return P.Page(" ".join(f"{name} opened plant {i} near the river in the autumn of that year. Workers there had "
                               f"asked for plan {i} in a letter to the board. The board gave them no answer to letter "
                               f"{i} for many weeks." for i in range(5)))
    cuts = P.for_sentence("With Acme, Birch and Cedar.", [page("Acme"), page("Birch"), page("Cedar")])
    assert [next(n for n in ("Acme", "Birch", "Cedar") if n in c) for c in cuts] == ["Acme", "Birch", "Cedar"] * 2
    assert len(P.for_sentence("With Acme, Birch and Cedar.", [page("Acme")])) == 3


def test_a_long_passage_keeps_its_own_sentence_whole():
    side = "The board " + "met again and again " * 40 + "in vain."
    mid = "Acme opened a plant " + "near the river " * 20 + "that year."
    [cut] = P.Page(f"{side} {mid} {side}").passages("The Acme plant.")[:1]
    assert mid in cut and len(cut) <= P.PASSAGE_CHARS and cut.startswith("\u2026 ") and cut.endswith(" \u2026")


def test_the_excerpt_is_what_the_notes_are_about_and_no_longer_than_its_limit():
    fill = " ".join(f"The board met for the {i}th time and nobody there had much to add." for i in range(200))
    page = P.Page(f"{fill} In the autumn Acme opened a plant near the river for that year. {fill}")
    got = page.excerpt("Acme opened a plant.")
    assert "In the autumn Acme opened a plant" in got and len(got) <= P.EXCERPT_CHARS
    start = page.excerpt("nothing in common")
    assert start.startswith("The board met for the 0th time") and 3000 < len(start) <= P.EXCERPT_CHARS
