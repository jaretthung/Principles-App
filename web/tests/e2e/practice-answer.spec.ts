import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { largeTextAsSet } from "./card-bar";
import { codeHolds } from "./settled";

// "Name the usual moves" (app/days/[date]/practice/[event]) on the build session's day of releases (port 3109), whose
// written brief carries a consensus that turns CPI's steps. What each screen holds is the unit tests' (step-practice);
// here: the way in, that the page as served holds nothing of the answer, and the form with and without the page's code.
const DAY = "http://localhost:3109/days/2023-12-19";
const CPI = `${DAY}/practice/cpi-2026-02-25`;
const PICKS = ["Up", "Down", "Little change", "Could go either way", "Down", "Up"];

test("CPI is answered before it is shown: nothing of the answer in the page, then the answer beside the day", async ({ page, request }) => {
  await page.goto(`${DAY}?event=cpi-2026-02-25`);
  await page.getByTestId("practise-link").click();
  await expect(page).toHaveURL(CPI);
  // The page and its data, as served.
  const html = await (await request.get(CPI)).text();
  expect(html).toContain("Name the usual moves");
  for (const x of ["Gold usually falls", "Treasury yield rises", "times its usual daily swing", "not_judged", "verdict", "+12.0", "1.60"]) expect(html).not.toContain(x);

  await page.getByLabel(/^Say why/).fill("Cooler prices, <b>lower</b> rates.");
  const markets = page.getByTestId("practise-market");
  await expect(markets).toHaveCount(PICKS.length);
  for (const [i, p] of PICKS.entries()) await markets.nth(i).getByLabel(p, { exact: true }).check();
  expect((await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()).violations).toEqual([]);
  await page.getByRole("button", { name: "Show how it went" }).click();

  const answer = page.getByTestId("practise-answer");
  await expect(answer.getByRole("heading", { name: "Your answer beside the day" })).toBeFocused();
  await expect(answer.getByTestId("practise-shown").first()).toContainText(/2-year Treasury yield.*You.*Up.*Usually.*Down.*That day.*\+12\.0 bp/);
  await expect(answer.getByTestId("practise-reason")).toContainText("Cooler prices, <b>lower</b> rates.");
  // Nothing left to change an answer with (links to other days are drawn where there are some: board-reads-live), nothing in the address, nothing kept in the browser, nothing past the edge.
  await expect(answer.locator("input, textarea, button, select")).toHaveCount(0);
  await expect(page).toHaveURL(CPI);
  expect(await page.evaluate(() => [localStorage.length + sessionStorage.length, document.documentElement.scrollWidth - innerWidth])).toEqual([0, 0]);
  expect((await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()).violations).toEqual([]);
  // The address alone always asks: it never opens on the answer.
  await page.reload();
  await expect(page.getByTestId("practise-form")).toBeVisible();
  await expect(answer).toHaveCount(0);
});

// The history and the scrolling are each engine's own. One window: a phone's, whose menu stands at the foot of every place.
test("Back to an answer finds it where the reader left it, and takes them nowhere", async ({ page }, { project }) => {
  test.skip(!["mobile-320", "webkit-320"].includes(project.name), "one window size");
  await page.goto(CPI);
  const markets = page.getByTestId("practise-market"), answer = page.getByTestId("practise-answer");
  for (const [i, p] of PICKS.entries()) await markets.nth(i).getByLabel(p, { exact: true }).check();
  await page.getByRole("button", { name: "Show how it went" }).click();
  await expect(answer.getByRole("heading", { name: "Your answer beside the day" })).toBeFocused();
  // Safari's engine may scroll to what took the focus only after it has it: two drawn frames, then the reader's own scroll.
  const drawn = () => page.evaluate(() => new Promise<number>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(Math.round(scrollY))))));
  await drawn();
  await answer.getByTestId("practise-steps").evaluate((s) => s.scrollIntoView({ block: "start", behavior: "instant" }));
  const left = await drawn();
  expect(left).toBeGreaterThan(500);
  await page.getByRole("link", { name: "Industries" }).filter({ visible: true }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Industries" })).toBeVisible();
  await page.goBack();
  await expect(answer).toBeVisible();
  await expect.poll(drawn, "the answer's place").toBe(left);
  await expect(answer.getByRole("heading", { name: "Your answer beside the day" })).not.toBeFocused();
});

// The layout is each engine's own. It sets its own two windows, so it runs once in each.
test("the answer's three facts stand side by side on a phone, and turn under one another where larger text needs it: nothing cut, nothing past the edge", async ({ page }, { project }) => {
  test.skip(!["mobile-320", "webkit-320"].includes(project.name), "sets its own windows");
  await page.goto(CPI);
  for (const [i, p] of PICKS.entries()) await page.getByTestId("practise-market").nth(i).getByLabel(p, { exact: true }).check();
  await page.getByRole("button", { name: "Show how it went" }).click();
  await expect(page.getByTestId("practise-shown")).toHaveCount(PICKS.length);
  // How many columns each market has, and by how much the widest words of any fact, and the page, are too wide.
  const read = () => page.evaluate(() => new Promise<{ w: number; columns: number[]; cut: number; past: number }>((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const rows = [...document.querySelectorAll('[data-testid="practise-shown"] dl')].map((d) => [...d.children] as HTMLElement[]);
    done({
      w: innerWidth,
      columns: [...new Set(rows.map((r) => new Set(r.map((f) => Math.round(f.getBoundingClientRect().left))).size))],
      cut: Math.max(...rows.flat().map((f) => f.scrollWidth - f.clientWidth)),
      past: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    });
  }))));
  for (const w of [320, 390]) {
    await page.setViewportSize({ width: w, height: 720 });
    await expect.poll(read, `ordinary text at ${w}`).toEqual({ w, columns: [3], cut: 0, past: 0 });
  }
  await largeTextAsSet(page);
  for (const [w, columns] of [[320, 1], [390, 2]] as const) {
    await page.setViewportSize({ width: w, height: 720 });
    await expect.poll(read, `text twice as large at ${w}`).toEqual({ w, columns: [columns], cut: 0, past: 0 });
  }
});

// Each engine scrolls to a question left out in its own way. It sets its own two windows, so it runs once in each.
test("sent with a question left out, the page stops where its market's name shows; a press on an answer never moves the page", async ({ page }, { project }) => {
  test.skip(!["mobile-320", "webkit-320"].includes(project.name), "sets its own windows");
  await page.goto(CPI);
  await codeHolds(page.getByTestId("practise-form"));
  const send = page.getByRole("button", { name: "Show how it went" });
  /** Every question answered but one, the button at the window's foot. */
  const allBut = (k: number) => page.getByTestId("practise-form").evaluate((f, k) => {
    f.querySelectorAll("fieldset").forEach((m, i) => { m.querySelectorAll("input")[1]!.checked = i !== k; });
    f.querySelector("button")!.scrollIntoView({ block: "end" });
  }, k);
  /** Two drawn frames on: the question's name and first answer whole in the window, and that answer with the focus. */
  const shown = (k: number) => page.getByTestId("practise-market").nth(k).evaluate((m, k) => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const name = m.querySelector("legend")!.getBoundingClientRect(), first = m.querySelector("input")!;
    done({ question: k, name: name.top >= 0 && name.bottom <= innerHeight, answer: first.getBoundingClientRect().bottom <= innerHeight, focus: document.activeElement === first });
  }))), k);
  for (const [width, height] of [[390, 844], [320, 568]] as const) {
    await page.setViewportSize({ width, height });
    if (width === 320) await largeTextAsSet(page);
    for (const k of PICKS.keys()) {
      await allBut(k);
      await send.click();
      await expect.poll(() => shown(k), `at ${width}px`).toEqual({ question: k, name: true, answer: true, focus: true });
    }
    // The last one is still to answer. Its first answer's words just under the window's top edge, its name above it.
    const words = page.getByTestId("practise-market").last().locator("label span").first();
    const place = () => page.evaluate(() => new Promise<number>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(Math.round(scrollY))))));
    await words.evaluate((e) => scrollBy({ top: e.getBoundingClientRect().top - 4, behavior: "instant" }));
    const at = await place();
    await words.click();
    await expect(page.getByTestId("practise-market").last().getByLabel("Up", { exact: true })).toBeChecked();
    expect(await place(), `after a press at ${width}px`).toBe(at);
  }
});

test("a form sent again after a refusal keeps the whole reason, and is answered", async ({ page }) => {
  await page.goto(CPI);
  const form = page.getByTestId("practise-form");
  const markets = page.getByTestId("practise-market");
  const reason = page.getByLabel(/^Say why/);
  // The longest reason, in characters of three bytes each and with line breaks: it travels twice on the second send.
  const typed = "\u6f22\n".repeat(20) + "\u6f22".repeat(460);
  await reason.fill(typed);
  for (const [i, p] of PICKS.entries()) if (i > 0) await markets.nth(i).getByLabel(p, { exact: true }).check();
  // The browser stops a form with a market left out; without that, the server does.
  await form.evaluate((f: HTMLFormElement) => { f.noValidate = true; });
  await form.getByRole("button").click();
  await expect(page.getByTestId("practise-refused")).toContainText("Still to choose: 2-year Treasury yield.");
  await expect(reason).toHaveValue(typed);
  await expect(markets.nth(1).getByLabel(PICKS[1]!, { exact: true })).toBeChecked();
  // Refused before the server knows which markets are asked: its reply names no pick, and they are still there.
  const event = (id: string) => form.locator("input[name=event]").evaluate((i: HTMLInputElement, v) => { i.value = v; }, id);
  await event("no-such-event");
  await form.getByRole("button").click();
  await expect(page.getByTestId("practise-refused")).toContainText("That event could not be found.");
  await expect(reason).toHaveValue(typed);
  for (const [i, p] of PICKS.entries()) if (i > 0) await expect(markets.nth(i).getByLabel(p, { exact: true })).toBeChecked();
  await event("cpi-2026-02-25");
  await markets.first().getByLabel(PICKS[0]!, { exact: true }).check();
  const [sent] = await Promise.all([page.waitForRequest((r) => r.method() === "POST"), form.getByRole("button").click()]);
  expect((await sent.response())!.status()).toBe(200);
  expect(await page.getByTestId("practise-reason").getByText("\u6f22").innerText()).toBe(typed);
});

test("a sending that is cut loses nothing: the words and every pick are there again, and the next sending answers", async ({ page }, { project }) => {
  test.skip(project.name === "webkit", "a phone's window only, in Safari's engine");
  await page.goto(CPI);
  const markets = page.getByTestId("practise-market"), stopped = page.getByTestId("practise-stopped"), form = page.getByTestId("practise-form");
  const send = form.getByRole("button", { name: "Show how it went" });
  await codeHolds(form);
  await page.getByLabel(/^Say why/).fill("Cooler prices, lower rates.");
  for (const [i, p] of PICKS.entries()) await markets.nth(i).getByLabel(p, { exact: true }).check();
  let sent = 0;
  // Cut before the server, then after it: an answer whose reply is lost.
  await page.route(CPI, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    if (++sent === 2) await route.fetch();
    if (sent <= 2) return route.abort("connectionreset");
    return route.continue();
  });
  for (const time of [1, 2]) {
    await send.click();
    await expect(stopped.getByRole("heading", { name: "No result came back" })).toBeFocused();
    await expect(stopped).toContainText("Nothing was saved. What you wrote and chose is still here until you reload or close this page.");
    expect((await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze()).violations.map((v) => v.id)).toEqual([]);
    await stopped.getByRole("button", { name: "Back to your answer" }).click();
    await expect(page.getByLabel(/^Say why/)).toHaveValue("Cooler prices, lower rates.");
    for (const [i, p] of PICKS.entries()) await expect(markets.nth(i).getByLabel(p, { exact: true })).toBeChecked();
    await expect(send).toBeFocused();
    await expect(send).toBeInViewport();
    // Going back sends nothing by itself, and nothing is kept in the browser or the address.
    expect(sent, "sendings").toBe(time);
    await expect(page).toHaveURL(CPI);
    expect(await page.evaluate(() => localStorage.length + sessionStorage.length + document.cookie.length)).toBe(0);
  }
  // By way of the event it is still there too.
  sent = 0;
  await send.click();
  await stopped.getByRole("link", { name: "Back to the event" }).click();
  await expect(page.locator("dialog.detail:modal")).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel(/^Say why/)).toHaveValue("Cooler prices, lower rates.");
  for (const [i, p] of PICKS.entries()) await expect(markets.nth(i).getByLabel(p, { exact: true })).toBeChecked();
  sent = 2;
  await send.click();
  await expect(page.getByTestId("practise-shown")).toHaveCount(PICKS.length);
  await expect(page.getByTestId("practise-reason")).toContainText("Cooler prices, lower rates.");
});

test.describe("without the page's code", () => {
  test.use({ javaScriptEnabled: false });
  const answerAll = async (page: import("@playwright/test").Page) => {
    for (const [i, p] of PICKS.entries()) await page.getByTestId("practise-market").nth(i).getByLabel(p, { exact: true }).check();
    await page.getByRole("button", { name: "Show how it went" }).click();
  };

  test("the form still answers; where the browser withholds its origin, a plain page leads back", async ({ page }) => {
    await page.goto(CPI);
    await answerAll(page);
    await expect(page.getByTestId("practise-shown")).toHaveCount(PICKS.length);
    // A release counted in thousands has the widest table: its last cell wraps, so a phone never scrolls sideways.
    await page.goto(`${DAY}/practice/jolts-2026-02-25`);
    await expect(page.getByTestId("event-rows")).toContainText("revised to");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await page.route(CPI, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const r = await route.fetch();
      await route.fulfill({ response: r, headers: { ...r.headers(), "referrer-policy": "no-referrer" } });
    });
    await page.goto(CPI);
    await answerAll(page);
    await expect(page.getByRole("heading", { name: "Your answer was not read" })).toBeVisible();
    await page.getByRole("link", { name: "Back to the event" }).click();
    await expect(page).toHaveURL(`${DAY}?event=cpi-2026-02-25`);
  });
});
