import { expect, test } from "@playwright/test";
import { firstFrame } from "./first-frame";

// Safari's engine draws nothing of a page until it has counted enough on it, and it never counts text whose font was
// still loading when the text was put there. On a slow line that is a white page. All three looks hold the page's code
// for good, as such a line would.
test("a page is drawn before its font has come, and what makes sure of it takes no room", async ({ browser, page, baseURL }, info) => {
  test.setTimeout(60_000);
  const { width, height } = info.project.use.viewport!;
  const card = "/days/2023-12-19?card=own-way-xlv";
  const look = (url: string, font: "never" | "asked for late") => firstFrame(browser, { url, font, width, height, baseURL: baseURL!, userAgent: info.project.use.userAgent });
  // Together, so that a red run says how each of them went.
  expect({
    "a card, its font never there": await look(card, "never"),
    "a card, its font asked for late": await look(card, "asked for late"),
    "the front page, its font never there": await look("/", "never"),
  }).toEqual({
    "a card, its font never there": "drawn",
    "a card, its font asked for late": "drawn",
    "the front page, its font never there": "drawn",
  });

  await page.goto("/glossary");
  const [withIt, without] = await page.evaluate(() => {
    const room = () => { const { scrollWidth, scrollHeight } = document.documentElement; return { scrollWidth, scrollHeight }; };
    const before = room();
    document.querySelector(".first-drawing")?.remove();
    return [before, room()];
  });
  expect(withIt).toEqual(without);
});
