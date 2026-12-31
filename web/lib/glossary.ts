/**
 * The one glossary: each term's plain meaning, written once. Every page that explains a term shows this entry (in
 * its popover, on /glossary, or as the text of a fixed note) rather than its own wording, so no term has two
 * meanings on the site.
 *
 * Rules, enforced by tests/unit/glossary.test.ts:
 * - `short` is one sentence of about 25 words or fewer. It holds no threshold, window length or count that a board
 *   carries: those stay in the board's own text.
 * - `read` (optional) is at most two sentences on how a reader uses the figure.
 * - `caveat` (optional) is one whole sentence of `read`, verbatim: how far the figure can be trusted. A page prints it
 *   where the figure is, so a reader who never opens the popover still sees it (tests/caveats.ts lists where).
 * - No causal words. A "tended to" entry says plainly that it is past co-movement and not a cause.
 * - A `short` appears nowhere else in the source. A page shows it through this module.
 *
 * The method entries (`method: true`) were checked by the analyst against what is computed. Change one only with
 * that sign-off.
 */

export type Page = "day" | "industries" | "principles";

export type GlossaryEntry = {
  /** The id: /glossary#<id> and <Term id>. */
  id: string;
  name: string;
  short: string;
  read?: string;
  /** The sentence of `read` that says how far the figure can be trusted, printed where the figure is. */
  caveat?: string;
  /** Other names a reader may know it by. */
  aliases?: readonly string[];
  /** Its meaning depends on how a figure is computed, so the analyst checked it against the code. */
  method?: boolean;
  /** The pages that use the term; /glossary lists them. */
  on: readonly Page[];
};

const ENTRIES: readonly GlossaryEntry[] = [
  {
    id: "robust-z", name: "Robust z", method: true, on: ["day"],
    short: "How far a move was from a typical day’s, counted in that measure’s usual daily swings, built so one freak past day barely shifts it.",
    read: "A large value either way marks a rare move for that measure; it says how unusual the move was, not why it happened. It counts from the middle day, not from zero.",
  },
  {
    id: "usual-daily-swing", name: "Usual daily swing", method: true, on: ["day"],
    short: "How far a market’s price or yield usually moves in a day, worked out from its own moves in the year before the day shown.",
    read: "Over many years, about two days in three stay within it. It says how big a move was for that market, not why it happened.",
  },
  {
    id: "percentile", name: "Percentile", method: true, on: ["day", "industries"],
    short: "Where a value sits among comparable past values, from 0 to 100: the 90th percentile is larger than 90 in every 100 of them.",
    read: "Near 100 means rare for that measure. The board’s own note says which past values it is set against.",
  },
  {
    id: "days-as-extreme", name: "Days as extreme", method: true, on: ["day", "industries"],
    short: "How many past trading days were at least as far from usual as this one: the fewer, the rarer.",
    read: "0 means none did in the history shown. The history’s length is printed with each table.",
  },
  {
    // analyst/src/mca/stats/checks.py, rate(): flagged only when z and percentile both pass; robust.py, score(): each
    // against the measure's own earlier values. A flag is a streak, a volume or a pair as often as a price move.
    id: "flag", name: "Flag", method: true, on: ["day"],
    short: "A test where both rarity measures agree: the reading was far from usual by robust z and among the rarest of its own past.",
    read: "One flag on a day can be chance alone. The day’s verdict compares the count of flags with chance.",
    caveat: "One flag on a day can be chance alone.",
  },
  {
    id: "chance", name: "Chance", method: true, on: ["day"],
    short: "Roughly the average number of flags an ordinary day would produce with nothing going on, since each check flags some ordinary days by accident.",
    read: "An ordinary day often shows somewhat more than this; a day near it may hold nothing at all, so read its cards as rare moves, not news.",
  },
  {
    id: "beta", name: "Beta", method: true, on: ["day", "industries"],
    short: "How much one measure has tended to move, on average, for each unit another moved, fitted over the window shown.",
    read: "A beta of 2 means that for each 1 unit the other moved, this one moved about 2 of its own units, on average, in the past: a past link, not a cause.",
  },
  {
    id: "usual-link", name: "Usual link", method: true, on: ["day"],
    short: "How two prices have moved together, worked out from their daily moves over the 60 trading days before the day shown.",
    read: "A card that went its own way is about the part of a move beyond this link. News can still explain that part.",
  },
  {
    id: "correlation", name: "Correlation", method: true, on: ["day"],
    short: "How closely two daily moves have lined up over the window shown: +1 is always in step, −1 always opposite, 0 no steady link.",
    read: "It says how steady the link was, not how big the moves were. A past link is not a cause.",
  },
  {
    id: "r2", name: "r²", aliases: ["r squared"], method: true, on: ["day", "industries"],
    short: "The share of the variation in one measure’s daily moves that lines up with a straight-line fit to another, from 0 (none) to 1 (all).",
    read: "Near 0, a fitted figure says little about any single day, however large its beta. Near 1, days mostly followed the fit.",
    caveat: "Near 0, a fitted figure says little about any single day, however large its beta.",
  },
  {
    id: "typical-move", name: "Typical move", method: true, on: ["industries"],
    short: "The size of an ordinary day’s change in a driver: the middle of its past daily changes, up or down, ignoring direction.",
    read: "Funds’ figures in the driver view are for a rise of this size, so drivers in different units can be read side by side.",
  },
  {
    id: "tended-to", name: "Tended to rise / fall with it", method: true, on: ["industries"],
    short: "The fund’s fitted move for a typical rise in the driver was up (or down) and clear of noise: past co-movement, not a cause.",
    read: "It says what happened together before, not that the driver moves the fund. Drivers move together, so figures for different drivers do not add up.",
    caveat: "Drivers move together, so figures for different drivers do not add up.",
  },
  {
    id: "no-detectable-link", name: "No detectable link", aliases: ["grey"], method: true, on: ["industries"],
    short: "A fitted figure too small, for its uncertainty, to tell apart from zero over the window shown; alone, the driver shows no detectable link.",
    read: "Grey is not proof of no link. With many figures on one page, a few coloured ones will stand out by chance.",
    caveat: "With many figures on one page, a few coloured ones will stand out by chance.",
  },
  {
    id: "too-few", name: "Too few", aliases: ["small sample"], method: true, on: ["day", "industries", "principles"],
    short: "Not enough past days to give a figure that means anything, so none is shown.",
    read: "Missing, not zero: the figure can appear once more days have built up.",
  },
  {
    id: "surprise", name: "Surprise", aliases: ["naive proxy"], method: true, on: ["day", "principles"],
    short: "How far a release came in from a simple stand-in, not economists’ consensus, counted in the size of its usual miss.",
    read: "A surprise measures the gap to the stand-in only, not what markets expected. The stand-in is the previous first print for a level and the mean of the last 3 first prints for a change (older days call it a naive proxy); 1 means a miss of the usual size.",
    caveat: "A surprise measures the gap to the stand-in only, not what markets expected.",
  },
  {
    id: "earnings-surprise", name: "Earnings surprise", method: true, on: ["day"],
    short: "How far a company’s reported earnings per share came in from the data provider’s estimate, counted in that company’s usual past misses.",
    read: "Not the same as a release’s surprise in the Events band, which is measured against a stand-in, not an estimate.",
  },
  {
    id: "base-rate", name: "Base rate", method: true, on: ["principles"],
    short: "How often the same move happened across all comparable days, whether or not the principle’s condition held.",
    read: "A principle shows something only if its hit rate clearly beats its base rate; a high hit rate beside an equally high base rate shows nothing.",
  },
  {
    id: "hit-rate", name: "Hit rate", on: ["principles"],
    short: "How often a principle’s expected move happened on the days its condition held.",
    read: "Read it beside the base rate on the same row, never alone.",
  },
  {
    id: "n", name: "n", aliases: ["cases"], method: true, on: ["industries", "principles"],
    short: "How many past cases with a known outcome, or past days, a figure is built from; the fewer, the less it can be leaned on.",
  },
  {
    id: "p-value", name: "p-value", method: true, on: ["principles"],
    short: "How often luck alone would put a hit rate at least this far above the base rate, if the principle added nothing.",
    read: "Small means hard to put down to luck, not the chance the principle is true. Across many rows, a few small p-values turn up by luck.",
    caveat: "Across many rows, a few small p-values turn up by luck.",
  },
  {
    id: "ranges", name: "50% and 95% ranges", method: true, on: ["principles"],
    short: "Two bands of hit rates the past cases leave plausible: the narrow one at 50%, the wide one at 95%; fewer cases widen both.",
    read: "If the base rate’s tick sits inside the wide band, the cases do not clearly show a hit rate different from it. Both ranges assume the cases are independent.",
    caveat: "Both ranges assume the cases are independent.",
  },
  {
    id: "sides", name: "Sides differ", method: true, on: ["day"],
    short: "The day’s own measure of a release and the library’s, from stored history, fall on opposite sides of a principle’s threshold; the day’s decided.",
    read: "The principle fired, or did not, on the day’s figure; treat that day as a borderline case for it.",
  },
  {
    id: "vs-spx", name: "Against the S&P 500", aliases: ["vs S&P 500"], method: true, on: ["day", "industries"],
    short: "A fund’s return minus SPY’s over the same days: how far it did better or worse than a fund tracking the S&P 500.",
  },
  // The markets the strip and the driver tables name. Facts about instruments: build signed off the wording against the
  // series and fund holdings (DGS2/DGS10, BAMLH0A0HYM2, HYG and IEF, UUP, DFII10, T10YIE).
  {
    id: "treasury-yield", name: "Treasury yield", aliases: ["10-year yield", "2-year yield"], on: ["day", "industries"],
    short: "The yearly return a US government bond pays if held to maturity, read from its market price: when the price falls, the yield rises.",
    read: "The 2-year sits closer to expected Fed policy and the 10-year also to longer-run growth and inflation; “10y minus 2y” is the gap between them.",
  },
  {
    id: "credit-spread", name: "Credit spread", aliases: ["high-yield spread"], on: ["day"],
    short: "How much more yield company bonds pay than Treasuries of similar length: a wider spread means lenders ask more to take on default risk.",
    read: "The figure here is for high-yield bonds (ICE BofA, option-adjusted). It is not the Credit row, which compares two funds’ returns.",
  },
  {
    id: "high-yield", name: "High yield", aliases: ["junk bonds"], on: ["day", "industries"],
    short: "Bonds from companies rated below investment grade, with a higher risk of default and higher yields than safer bonds; also called junk bonds.",
  },
  {
    id: "credit-row", name: "Credit (HYG minus IEF)", method: true, on: ["day", "industries"],
    short: "The day’s return on a high-yield bond fund (HYG) minus a Treasury fund’s (IEF), in percentage points: a return gap, not a spread.",
    read: "It also rises when Treasury yields rise with no change in credit risk; the credit spread is the cleaner measure.",
  },
  {
    id: "dollar-index", name: "Dollar index", aliases: ["DXY", "US dollar", "UUP"], on: ["day", "industries"],
    short: "The US dollar’s value against six major currencies, most heavily the euro; here the dollar is followed through UUP, a fund holding dollar-index futures.",
  },
  {
    id: "real-nominal", name: "Real and nominal yields", aliases: ["real yield", "TIPS"], on: ["principles"],
    short: "A nominal yield is the rate as quoted; a real yield is what is left after expected inflation, read from inflation-protected Treasuries (TIPS).",
  },
  {
    id: "breakeven", name: "Breakeven inflation", aliases: ["breakevens"], on: ["principles"],
    short: "The inflation rate markets imply over a term: the gap between a nominal Treasury yield and the TIPS yield of the same length.",
    read: "It also holds risk and liquidity premiums, so it is not a pure inflation forecast.",
  },
  {
    id: "basis-point", name: "Basis point (bp)", on: ["day", "industries"],
    short: "One hundredth of a percentage point: a yield going from 4.00% to 4.10% has risen 10 basis points.",
  },
  {
    id: "percentage-point", name: "Percentage point (pp)", on: ["day", "industries", "principles"],
    short: "The plain difference between two percentages: from 2% to 3% is one percentage point, though 50% more.",
  },
  {
    id: "session", name: "Session", on: ["industries"],
    short: "One trading day: the market from its open to its close.",
  },
  {
    id: "window", name: "Window", on: ["industries"],
    short: "The run of most recent trading days a figure is fitted over; each new trading day joins it and the oldest drops out.",
    read: "A shorter window follows recent days closely; a longer one is steadier. Each table says which window it uses.",
  },
  {
    id: "withheld", name: "Withheld", aliases: ["held back"], on: ["day"],
    short: "Kept off the page: it failed a check against its numbers, or its data were incomplete; the reason sits beside it.",
  },
  {
    id: "provisional", name: "Provisional", on: ["day"],
    short: "Read from part of the day’s data before the day ended; the next run replaces it with the full day.",
  },
  {
    id: "retimed", name: "Retimed", on: ["day"],
    short: "Timed again after the brief, from intraday prices published later; the card says whether the new timing still fits the explanation.",
  },
  {
    id: "practice-mode", name: "Practice mode", aliases: ["hidden explanation"], on: ["day", "principles"],
    short: "Hides each explanation, and each principle’s record, until you show it, or make your own call on a move, so you think first.",
  },
  {
    id: "stale", name: "Stale", on: ["day", "industries"],
    short: "From an earlier date than the page’s own day, as nothing newer was available; the date it is from sits beside it.",
  },
  {
    id: "old-price-basis", name: "Old price basis", method: true, on: ["industries"],
    short: "A split or dividend this fund had is not yet worked into its stored price history, so any figure spanning that date is off.",
    read: "The date is printed beside it; figures wholly after that date are unaffected.",
  },
];

export const GLOSSARY: ReadonlyMap<string, GlossaryEntry> = new Map(ENTRIES.map((e) => [e.id, e]));

/** Every entry, in the order /glossary lists them: alphabetical by name. */
export const glossaryEntries = (): readonly GlossaryEntry[] =>
  [...ENTRIES].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));

/** One entry by id; an unknown id is a programming error, caught by the unit test that scans every <Term id>. */
export function entry(id: string): GlossaryEntry {
  const e = GLOSSARY.get(id);
  if (!e) throw new Error(`No glossary entry "${id}"`);
  return e;
}

/** The entry's trust caveat, printed where its figure is: one wording, the entry's own. */
export function caveatOf(id: string): string {
  const c = entry(id).caveat;
  if (!c) throw new Error(`Glossary entry "${id}" has no caveat`);
  return c;
}

export const glossaryHref = (id: string): string => `/glossary#${id}`;

export const PAGE_NAMES: Readonly<Record<Page, { name: string; href: string }>> = {
  day: { name: "Day pages", href: "/" },
  industries: { name: "Industries", href: "/industries" },
  principles: { name: "Principles", href: "/principles" },
};

/**
 * Runs inline in <head>. Where the browser has no popovers, a term (data-term) goes to its entry on /glossary
 * instead of doing nothing. Plain ES5.
 */
export const TERM_FALLBACK_SCRIPT =
  "(function(){if(typeof HTMLElement!=='undefined'&&HTMLElement.prototype.hasOwnProperty('popover'))return;" +
  "document.addEventListener('click',function(e){var t=e.target;while(t&&t.nodeType===1&&!t.hasAttribute('data-term'))t=t.parentNode;" +
  "if(t&&t.nodeType===1){e.preventDefault();location.href=t.getAttribute('data-term');}},true);})();";
