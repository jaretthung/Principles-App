import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A press on a link that the server has to answer shows nothing until the answer comes, unless the link carries the
// waiting mark (components/LinkPending.tsx). Read from the source, so that the next link is not forgotten: each <Link>
// has the mark or stands in the list below.
const WEB = join(__dirname, "../..");

/** Links without the mark, by file, each by what it leads to as the source writes it. */
const WITHOUT: Record<string, string[]> = {
  // Shown once something is missing or has gone wrong.
  "app/calls/page.tsx": ['"/"'],
  "app/days/[date]/practice/[event]/error.tsx": ["{day}"],
  "app/not-found.tsx": ['"/days"'],
  "app/not-invited/page.tsx": ['"/days"'],
  "app/sign-in/page.tsx": ['"/days"'],
  // From one page to another, not in a panel nor on the industries page's own switches: not marked so far.
  "app/days/page.tsx": ['{f.value ? `/days?verdict=${f.value}` : "/days"}', '"/days"'],
  "app/industries/page.tsx": ['{hrefFor({ kind: "day", date: read.value.date })}'],
  "app/search/page.tsx": ["{i.href}"],
  "components/EventDetail.tsx": ["{practise}"],
  "components/EventsBand.tsx": ['{hrefFor({ kind: "principle", id: l.claim })}'],
  "components/FundLink.tsx": ['{hrefFor({ kind: "fund", ticker, from })}'],
  "components/Library.tsx": ["{dayHref}", '{hrefFor({ kind: "day", date: o.date })}', '{hrefFor({ kind: "day", date: tr.date })}'],
  "components/MarketStrip.tsx": ["{links.get(r.id)!}"],
  "components/MorningView.tsx": ['{hrefFor({ kind: "principle", id: p.id })}', "{eventDay.href(s.watch.key)}", "{eventDay.href(it.key)}"],
  "components/SearchBox.tsx": ['"/glossary"'],
  "components/WhyGate.tsx": ["{practise}"],
  "components/YourCall.tsx": ['"/calls"'],
  // The tutor's.
  "app/tutor/memory/page.tsx": ['"/tutor"', '"/tutor"'],
  "app/tutor/page.tsx": ['"/tutor"', "{`/tutor?thread=${t.id}`}", '"/tutor/memory"'],
  "components/DayTutor.tsx": ["{`/tutor?thread=${quiz.thread}`}", "{href}"],
  "components/QuizPanel.tsx": ["{`/days/${quiz.date}`}"],
  "components/QuizStart.tsx": ["{`/tutor?thread=${openThread}`}"],
  "components/TutorAnswer.tsx": ["{p.href}"],
  "components/TutorChat.tsx": ['"/tutor"', "{`/tutor?thread=${quizThread}`}", "{`/days/${day}`}"],
};

const files = ["app", "components"].flatMap((dir) =>
  readdirSync(join(WEB, dir), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx")).map((f) => `${dir}/${f}`)).sort();
/** Each <Link> of a file, from its opening to its end. None stands in another, and none is without an end. */
const links = files.flatMap((file) => {
  const src = readFileSync(join(WEB, file), "utf8").replace(/^ *(\/\/|\*|\/\*).*$/gm, "");
  const found = src.match(/<Link\b[\s\S]*?<\/Link>/g) ?? [];
  expect(found.length, `${file}: every <Link> has its </Link>`).toBe((src.match(/<Link\b/g) ?? []).length);
  return found.map((text) => ({ file, text, to: /\bhref=("[^"]*"|\{(?:[^{}]|\{[^{}]*\})*\})/.exec(text)?.[1] ?? "?", marked: text.includes("<LinkPending />") }));
});

describe("a press that waits on the server says so", () => {
  it("every link has the waiting mark, or is listed here with those that have none", () => {
    const bare: Record<string, string[]> = {};
    for (const l of links) if (!l.marked) (bare[l.file] ??= []).push(l.to);
    expect(bare).toEqual(WITHOUT);
  });

  it("every link that opens a panel has it, listed or not", () => {
    const panels = links.filter((l) => l.text.includes("data-panel-link"));
    expect(panels.length).toBeGreaterThan(8);
    expect(panels.filter((l) => !l.marked).map((l) => `${l.file} ${l.to}`)).toEqual([]);
  });

  it("a link that opens a panel on the day it stands on, or another day's card, fetches nothing before the press", () => {
    // Next asks the server for every link in view before anyone presses it, and for a day's page that reads the whole
    // day again, for its title: some 30 requests on one day. The press is no slower without (measured, unit R).
    const onDay = links.filter((l) => l.text.includes("data-panel-link") || /kind: "card"/.test(l.text));
    expect(onDay.length).toBeGreaterThan(10);
    expect(onDay.filter((l) => !l.text.includes("prefetch={false}")).map((l) => `${l.file} ${l.to}`)).toEqual([
      // Opens a principle on the Principles page: no day is read for it.
      "components/Library.tsx {claimHref(claim.v.id)}",
    ]);
  });
});
