import { expect, test, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { barOf, belowClose, closeFree, focusClearOfBar, largeText, largeTextAsSet } from "./card-bar";
import { settled } from "./settled";
import { holdScripts } from "./hold-scripts";
import { accessToken, auth } from "./live-reads";
import { landsBelowMenu } from "./below-menu";

// The stand-in this spec's server reads (playwright.config.ts: MOCK).
const LIVE_MOCK = "http://127.0.0.1:3131";

// "Your call" in live mode, against tests/e2e/mock-supabase.mjs: the call is
// written through the Server Action with the reader's session, and the
// database's answer, yes or no, is shown as it is.

async function expectNoA11yViolations(page: Page) {
  await settled(page);
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function signIn(page: Page, from: string) {
  await page.goto(from);
  await page.getByLabel("Email address").fill("owner@example.com");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Six-digit code").fill("246810");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByTestId("detail-panel")).toBeVisible();
}

/**
 * Makes `date` the newest stored day for this sign-in, its next close still ahead (the stand-in's newest-<date>), and
 * opens one of its cards: every fixture day is long past, so on the live server each of them is over for a call. Code
 * wrote the brief of 2024-12-03, so its cards ask no cause and the bar offers the call.
 */
async function openNewest(page: Page, date: string, card: string) {
  const r = await page.request.post(`${LIVE_MOCK}/mock/brief-scenario?name=newest-${date}`, auth(await accessToken(page)));
  expect(r.status()).toBe(204);
  await page.goto(`/days/${date}?card=${card}`);
  // The page's code has run and nothing moves, so a test may measure at once.
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await settled(page);
  await expect(page.getByTestId("detail-panel").getByTestId("why-bar")).toHaveAttribute("data-bar", date === "2024-12-03" ? "record" : "ask");
}

/** On a day that is over the form is folded shut. */
const openForm = (page: Page) => page.getByTestId("your-call").getByText("Make a call from now").click();

test("a day that is over: the form says a call would be about now, and the bar offers the explanation alone; on a day that is not, the call's own start is said", async ({ page }) => {
  await signIn(page, "/days/2024-10-11?card=size-acn");
  const panel = page.getByTestId("detail-panel"), call = panel.getByTestId("your-call");
  await expect(call.getByTestId("call-ask")).toHaveText("This day is over. A call recorded now starts at the next market close, so it is about ACN from now, not from Oct 11, 2024.");
  await expect(call.getByRole("group", { name: "ACN from now" })).toBeHidden();
  await expectNoA11yViolations(page);
  await openForm(page);
  await expect(call.getByRole("group", { name: "ACN from now" })).toBeVisible();
  await expect(call.getByTestId("call-base")).toHaveCount(0);
  await expect(panel.getByTestId("why-bar")).toHaveAttribute("data-bar", "ask");
  await expect(panel.getByTestId("why-record")).toHaveCount(0);
  await expect(panel.getByTestId("why-lead")).toHaveCount(0);
  // In the form, so the bar is not pinned over part of it: a choice cut by the bar's edge reads as too small to press.
  await call.getByRole("radio", { name: "Up" }).focus();
  await expectNoA11yViolations(page);
  // The newest fixture day is over too: its next close passed long ago, though no newer day is stored.
  await page.goto("/days/2024-12-03?card=own-way-hd");
  await expect(call.getByTestId("call-ask")).toContainText("This day is over.");

  await openNewest(page, "2024-10-11", "size-acn");
  await expect(call.getByTestId("call-ask")).toHaveText("Recording a call also shows the explanation.");
  await expect(call.getByTestId("call-fold")).toHaveCount(0);
  await call.getByRole("radio", { name: "Up" }).check();
  await call.getByLabel("Reason, in a line").fill("Momentum");
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByTestId("call-status")).toContainText(/Recorded: ACN up over 5 trading days\. It starts at the close of [A-Z][a-z]{2} \d{1,2}, \d{4}\./);
});

test("a call is recorded, said back in words, and listed under Your calls", async ({ page }) => {
  await signIn(page, "/days/2024-10-11?card=size-acn");
  const call = page.getByTestId("your-call");
  await expect(call.getByTestId("call-disabled")).toHaveCount(0);
  await openForm(page);

  // Nothing chosen: the form says what is missing in its own words, and nothing is sent.
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByText("Choose a direction.")).toBeVisible();
  await expect(call.getByText(/Write the reason in a line/)).toBeVisible();

  // A refusal never clears what was chosen and typed.
  await call.getByRole("radio", { name: "20 trading days" }).check();
  await call.getByLabel("Reason, in a line").fill("Results beat and the sector is strong");
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByText("Choose a direction.")).toBeVisible();
  await expect(call.getByText(/Write the reason in a line/)).toHaveCount(0);
  await expect(call.getByLabel("Reason, in a line")).toHaveValue("Results beat and the sector is strong");
  await expect(call.getByRole("radio", { name: "20 trading days" })).toBeChecked();

  await call.getByRole("radio", { name: "Beats a benchmark" }).check();
  await expect(call.getByLabel("Benchmark", { exact: true })).toHaveValue("SPY");
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByTestId("call-status")).toContainText("Recorded: ACN to beat SPY over 20 trading days. It starts at the next market close.");
  await expectNoA11yViolations(page);

  await call.getByRole("link", { name: "See your calls" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Your calls" })).toBeVisible();
  // A client-side navigation commits the title a frame after the page; wait before axe.
  await expect(page).toHaveTitle("Your calls | Market Close Analyst");
  const rows = page.getByTestId("call-row");
  await expect(rows.filter({ hasText: "ACN to beat SPY over 20 trading days" }).first()).toContainText("Not started yet");
  await expect(rows.filter({ hasText: "SMH to beat SPY over 5 trading days" })).toContainText("Hit, +1.84 pts vs SPY");
  await expect(rows.filter({ hasText: "TLT down over 20 trading days" })).toContainText("Waiting for the close");
  // The record by horizon: the count always, no rate below ten scored calls.
  const record = page.getByTestId("running-record");
  await expect(record.locator('tr[data-horizon="5"]')).toContainText("1 scored so far");
  await expect(record.locator('tr[data-horizon="20"]')).toContainText("0 scored so far");
  await expect(record).not.toContainText("%)");
  // Hiding the explanation is a choice in this browser, not proof: the record says so.
  await expect(page.getByTestId("record-caveat")).toHaveText("The record doesn’t show whether you had read a card’s explanation before you made the call.");
  await expectNoA11yViolations(page);
});

test("with the explanation held back, recording a call opens that card's own, and only that card's", async ({ page }) => {
  await signIn(page, "/days/2024-10-11?card=size-acn");
  await openNewest(page, "2024-10-11", "size-acn");
  const panel = page.getByTestId("detail-panel");
  // Practice mode is on at first, and the card asks why it moved: the bar leads there, or shows the explanation.
  await expect(panel.getByTestId("cause-candidates")).toBeHidden();
  await expect(panel.getByTestId("why-bar")).toHaveAttribute("data-bar", "ask");
  // The owner can record a call, so here the top line offers one.
  await expect(page.getByTestId("practice-on")).toHaveText("Practice mode is on: causes stay hidden until you make a call or choose to show them.", { useInnerText: true });
  const call = panel.getByTestId("your-call");
  // The confirmation is a live status region from the start, so it is announced although focus moves on.
  await expect(call.getByTestId("call-status")).toHaveAttribute("role", "status");
  await expect(call.getByTestId("call-status")).toBeEmpty();
  await call.getByRole("radio", { name: "Up" }).check();
  await call.getByLabel("Reason, in a line").fill("Momentum");
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByRole("status")).toContainText("Recorded: ACN up over 5 trading days.");
  await expect(panel.getByRole("heading", { level: 3, name: "Why it moved" })).toBeFocused();
  await expectNoA11yViolations(page);
  await expect(panel.getByTestId("cause-candidates")).toBeVisible();
  // Only this card opens: the day's story waits until every card is open or it is shown (practice-coverage.spec.ts).
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("mca.revealed"))) ?? "{}")["2024-10-11"]).toEqual(["size-acn"]);
  await page.keyboard.press("Escape");
  await expect(page.locator("#card-size-acn").getByTestId("cause-line")).toBeVisible();
  await expect(page.locator("article.tile").nth(1).getByTestId("cause-line")).toBeHidden();
});

test("the database's refusal is shown plainly, in its own words too", async ({ page }) => {
  await signIn(page, "/days/2024-10-11?card=size-acn");
  const call = page.getByTestId("your-call");
  await openForm(page);
  await call.getByRole("radio", { name: "Down" }).check();
  await call.getByLabel("Reason, in a line").fill("Signed in, but not the owner");
  await call.getByRole("button", { name: "Record my call" }).click();
  const alert = call.getByRole("alert");
  await expect(alert).toContainText("The database refused this call: only the owner’s account can record calls.");
  await expect(alert).toContainText('new row violates row-level security policy for table "market_views"');
});

// What the page says and where the reader is after a call is sent (components/YourCall.tsx). A call can't be undone, so
// nothing here may leave a reader believing one was recorded that was not, or sending one twice.
test.describe("after Record my call", () => {
  test.beforeEach(({}, info) => { test.skip(info.project.name === "live-dark", "words, focus and rows: no colour of their own"); });
  const MISSING = "something in the form is missing or can’t be used.";
  const LOST = "No answer came, so it isn’t known whether this call was recorded. Look at your calls (opens a new tab) before you send it again.";
  /** The rows the stand-in holds with this reason: every test writes its own. */
  const rows = async (page: Page, reason: string) => {
    const r = await page.request.get(`${LIVE_MOCK}/rest/v1/market_views`, auth(await accessToken(page)));
    return ((await r.json()) as { reason: string }[]).filter((v) => v.reason === reason).length;
  };
  /** Every answer of this sign-in waits, so there is a time in which a call is under way. */
  const slowed = async (page: Page, ms: number) => {
    expect((await page.request.post(`${LIVE_MOCK}/mock/read-delay?ms=${ms}`, auth(await accessToken(page)))).status()).toBe(204);
  };
  const parts = (page: Page) => {
    const panel = page.getByTestId("detail-panel"), call = panel.getByTestId("your-call");
    return { panel, call, up: call.getByRole("radio", { name: "Up", exact: true }), reason: call.getByLabel("Reason, in a line"),
      record: call.getByRole("button", { name: "Record my call" }), saved: call.getByTestId("call-saved"), not: call.getByTestId("call-not"), lost: call.getByTestId("call-lost") };
  };
  /** Wholly on the screen, under neither the row with Close nor the pinned bar. */
  const clear = (page: Page, part: Locator) => expect.poll(() => part.evaluate((e) => {
    const d = e.closest("dialog")!, r = e.getBoundingClientRect(), bar = d.querySelector<HTMLElement>('[data-testid="why-bar"]');
    const foot = bar?.checkVisibility() && getComputedStyle(bar).position === "sticky" ? bar.getBoundingClientRect().top : innerHeight;
    return { above: Math.max(0, Math.round(d.querySelector(".detail__bar")!.getBoundingClientRect().bottom - r.top)), below: Math.max(0, Math.round(r.bottom - foot)) };
  })).toEqual({ above: 0, below: 0 });

  test("an incomplete one: it says so by the button, and the focus is on what is missing, with nothing chosen for the reader", async ({ page }) => {
    await signIn(page, "/days/2024-10-11?card=size-acn");
    await openNewest(page, "2024-10-11", "size-acn");
    const { call, up, reason, record, not, saved } = parts(page);
    await record.click();
    await expect(not).toHaveText(`Not recorded: ${MISSING}`);
    await expect(up).toBeFocused();
    await expect(up).toHaveAccessibleDescription("Choose a direction.");
    await expect(call.locator('[name="direction"]:checked')).toHaveCount(0);
    await clear(page, call.locator(".choice").first());
    await expectNoA11yViolations(page);
    // The next thing missing, with what was given kept; sent by Enter in the field itself.
    await up.check();
    await reason.focus();
    await page.keyboard.press("Enter");
    await expect(call.getByText("Choose a direction.")).toHaveCount(0);
    await expect(not).toHaveText(`Not recorded: ${MISSING}`);
    await expect(reason).toBeFocused();
    await expect(up).toBeChecked();
    await clear(page, reason.locator("xpath=.."));
    // A field at fault behind a shut fold: the fold opens. The page offers no such cause, so the test makes one.
    await reason.fill("Behind the fold");
    await call.locator('[name="cause_type"]').nth(1).evaluate((e: HTMLInputElement) => { e.value = "not_a_cause"; e.checked = true; });
    await expect(call.locator(".call__cause")).not.toHaveAttribute("open");
    await record.click();
    await expect(call.locator('[name="cause_type"]').nth(1)).toBeFocused();
    await expect(call.locator(".call__cause")).toHaveAttribute("open");
    await expect(saved).toHaveCount(0);
    expect(await rows(page, "Behind the fold")).toBe(0);
  });

  test("two sendings at once, or one while another is under way, are one call; the slow second press says that nothing more was recorded", async ({ page }, info) => {
    await signIn(page, "/days/2024-10-11?card=size-acn");
    await openNewest(page, "2024-10-11", "size-acn");
    const { call, up, reason, record, saved, not } = parts(page), said = (what: string) => `${what}, ${info.project.name}, try ${info.retry}.${info.repeatEachIndex}`;
    // Shown first, so the card opens nothing and the reader stays by the button.
    await page.getByTestId("detail-panel").getByTestId("why-show").click();
    for (const [i, how] of (["click", "requestSubmit"] as const).entries()) {
      await up.check();
      await reason.fill(said(how));
      await record.evaluate((b: HTMLButtonElement, by) => { for (let n = 0; n < 2; n++) if (by === "click") b.click(); else b.form!.requestSubmit(); }, how);
      await expect(saved).toHaveCount(i + 1);
    }
    await slowed(page, 400);
    await up.check();
    await reason.fill(said("under way"));
    await record.click();
    const busy = call.getByRole("button", { name: "Recording…" });
    await expect(busy).toHaveAttribute("aria-disabled", "true");
    await expect(busy).toBeFocused();
    await busy.evaluate((b: HTMLButtonElement) => { b.click(); b.form!.requestSubmit(); });
    await page.keyboard.press("Enter");
    await expect(saved).toHaveCount(3);
    await expect(record).toBeFocused();
    await expect(not).toHaveCount(0);
    await slowed(page, 0);
    // The slow double press: the form is empty by now. Both things are true, and both are said.
    await page.keyboard.press("Enter");
    await expect(not).toHaveText(`Nothing more was recorded: ${MISSING}`);
    await expect(saved).toHaveCount(3);
    await expect(saved.last()).toContainText("Recorded: ACN up over 5 trading days.");
    // On the screen, both of them, whatever is missing further up: else a reader records it again.
    await expect(record).toBeFocused();
    await clear(page, saved.last());
    await clear(page, not);
    // Begun again, it is an incomplete call like any other.
    await reason.fill("Begun again");
    await page.keyboard.press("Enter");
    await expect(up).toBeFocused();
    await expect(up).not.toBeChecked();
    await expect(not).toHaveText(`Nothing more was recorded: ${MISSING}`);
    expect(await rows(page, "Begun again")).toBe(0);
    for (const how of ["click", "requestSubmit", "under way"]) expect(await rows(page, said(how)), how).toBe(1);
  });

  test("with nothing to open, the focus stays on the button and the words are in view; a reader who went elsewhere is left there", async ({ page }) => {
    await signIn(page, "/days/2024-10-11?card=size-acn");
    const { panel, call, up, reason, record, saved, not } = parts(page);
    await panel.getByTestId("why-show").click();
    await openForm(page);
    await up.check();
    await reason.fill("By Enter");
    await page.keyboard.press("Enter");
    await expect(saved).toContainText("Recorded: ACN up over 5 trading days.");
    await expect(record).toBeFocused();
    await clear(page, saved);
    // Refused by the database.
    await up.check();
    await reason.fill("Signed in, but not the owner");
    await record.click();
    await expect(not).toContainText("Nothing more was recorded. The database refused this call");
    await expect(record).toBeFocused();
    await clear(page, not);
    await expect(reason).toHaveValue("Signed in, but not the owner");
    // Gone to the head of the card, with the fold shut, while an incomplete one is under way.
    await reason.fill("");
    await slowed(page, 400);
    await record.click();
    await call.getByTestId("call-fold").evaluate((d: HTMLDetailsElement) => { d.open = false; });
    await panel.getByTestId("panel-next").focus();
    await panel.evaluate((d) => { d.scrollTop = 0; });
    await expect(not).toHaveText(`Nothing more was recorded: ${MISSING}`);
    await expect(panel.getByTestId("panel-next")).toBeFocused();
    expect(await panel.evaluate((d) => d.scrollTop)).toBe(0);
    // Still in the form: the fold opens for the field.
    await openForm(page);
    await record.click();
    await call.getByTestId("call-fold").evaluate((d: HTMLDetailsElement) => { d.open = false; });
    await expect(reason).toBeFocused();
    await expect(call.getByTestId("call-fold")).toHaveAttribute("open");
  });

  test("no answer: the card and all that was typed stay, and it says that nobody knows; the next one is recorded", async ({ page }, info) => {
    await signIn(page, "/days/2024-10-11?card=size-acn");
    await openNewest(page, "2024-10-11", "size-acn");
    const { panel, up, reason, record, saved, not, lost } = parts(page), said = (what: string) => `${what}, ${info.project.name}, try ${info.retry}.${info.repeatEachIndex}`;
    let cut: "never sent" | "stored" | "updated" | "not found" | "no" = "never sent";
    await page.route("**/days/**", async (route) => {
      if (route.request().method() !== "POST" || cut === "no") return route.fallback();
      if (cut === "updated" || cut === "not found") {
        return route.fulfill({ status: 404, contentType: "text/plain", body: "Server action not found.", headers: cut === "updated" ? { "x-nextjs-action-not-found": "1" } : {} });
      }
      if (cut === "stored") await route.fetch();
      await route.abort("connectionreset");
    });
    const looks = async (typed: string) => {
      await expect(lost).toHaveText(LOST);
      await expect(lost.getByRole("link")).toHaveAttribute("target", "_blank");
      await expect(not).toHaveCount(0);
      await expect(saved).toHaveCount(0);
      await expect(record).toBeFocused();
      await clear(page, lost);
      await expect(up).toBeChecked();
      await expect(reason).toHaveValue(typed);
      await expect(panel.getByTestId("card-why")).toBeHidden(); // nothing opened: it is not known to be recorded
    };
    await up.check();
    await reason.fill(said("cut"));
    await record.click();
    await looks(said("cut"));
    expect(await rows(page, said("cut"))).toBe(0);
    await expectNoA11yViolations(page);
    cut = "stored";
    await reason.fill(said("stored"));
    await record.click();
    await expect.poll(() => rows(page, said("stored"))).toBe(1);
    await looks(said("stored"));
    // A site updated since says so, and what was typed can still be copied. A 404 of another kind tells nobody anything.
    cut = "updated";
    await reason.fill(said("updated"));
    await record.click();
    await expect(not).toHaveText("Not recorded: the site has been updated since you opened this page. Copy your reason, reload the page and record it again.");
    await expect(lost).toHaveCount(0);
    await expect(record).toBeFocused();
    await clear(page, not);
    await expect(up).toBeChecked();
    expect(await reason.evaluate((i: HTMLInputElement) => { i.select(); return i.value.slice(i.selectionStart!, i.selectionEnd!); })).toBe(said("updated"));
    expect(await rows(page, said("updated"))).toBe(0);
    cut = "not found";
    await record.click();
    await looks(said("updated"));
    // The site answers, but the database's own answer to it was lost.
    cut = "no";
    await reason.fill(said("answer lost"));
    await record.click();
    await expect.poll(() => rows(page, said("answer lost"))).toBe(1);
    await looks(said("answer lost"));
    await reason.fill(said("after"));
    await record.click();
    await expect(saved).toHaveCount(1);
    await expect(lost).toHaveCount(0);
    expect(await rows(page, said("after"))).toBe(1);
  });
});

test("a refusal that comes back before the page's code runs is never behind the fold", async ({ page }) => {
  // Sent by the browser itself, the call comes back as a new page, which the server drew with the form's answer in it.
  await signIn(page, "/days/2024-10-11?card=size-acn");
  const release = await holdScripts(page);
  await page.goto("/days/2024-10-11?card=size-acn", { waitUntil: "commit" });
  const call = page.getByTestId("your-call");
  await openForm(page);
  await call.getByLabel("Reason, in a line").fill("Results beat");
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByText("Choose a direction.")).toBeVisible();
  await expect(call.getByTestId("call-not")).toHaveText("Not recorded: something in the form is missing or can’t be used.");
  await expect(call.getByLabel("Reason, in a line")).toHaveValue("Results beat");
  await expect(page.locator("dialog.detail:modal")).toHaveCount(0); // the page's code has not run
  // Then it runs: the answer was not to a sending of its own, so the focus is where every opened card has it.
  await release();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(page.locator("#panel-title")).toBeFocused();
  await expect(call.getByLabel("Reason, in a line")).toHaveValue("Results beat");
});

test("a call recorded with words in the box above it: they stand beside the cause, and are not in the call or any request", async ({ page }) => {
  const WORD = "zqxmarked";
  await signIn(page, "/days/2024-10-11?card=size-acn");
  await openNewest(page, "2024-10-11", "size-acn");
  const panel = page.getByTestId("detail-panel"), call = panel.getByTestId("your-call");
  const sent: string[] = [];
  page.on("request", (r) => sent.push(`${r.method()} ${r.url()} ${JSON.stringify(r.headers())} ${r.postData() ?? ""}`));
  await panel.getByRole("textbox", { name: "Why do you think it moved?" }).fill(WORD);
  await call.getByRole("radio", { name: "Up" }).check();
  await call.getByLabel("Reason, in a line").fill("Momentum");
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByRole("status")).toContainText("Recorded: ACN up over 5 trading days.");
  await expect(panel.getByRole("heading", { level: 3, name: "Why it moved" })).toBeFocused();
  const echo = panel.getByTestId("what-you-wrote");
  await expect(echo).toContainText(WORD);
  await expect(echo).not.toContainText("Momentum"); // the call's reason is about what comes next
  expect(sent.some((s) => s.startsWith("POST") && s.includes("Momentum"))).toBe(true);
  expect(sent.filter((s) => s.includes(WORD))).toEqual([]);
  // Practised again, the card asks afresh, and what was recorded is still said and not sent again.
  const posts = () => sent.filter((s) => s.startsWith("POST")).length, before = posts();
  const again = panel.getByRole("button", { name: "Practise this card again" });
  await expect(again).toHaveAccessibleDescription("Hides this explanation again and clears what you wrote. Calls you recorded stay.");
  await again.click();
  await expect(panel.getByTestId("card-why")).toBeHidden();
  await expect(panel.getByRole("textbox", { name: "Why do you think it moved?" })).toHaveValue("");
  await expect(call.getByRole("status")).toContainText("Recorded: ACN up over 5 trading days.");
  expect(posts()).toBe(before);
});

test("typing begun before the page's code runs goes on into the same field after it runs", async ({ page }) => {
  // A reader on a slow phone opens a card's address and starts the reason before the page's code has run. When it
  // runs, the sheet becomes a modal dialog (components/DetailPanel.tsx): the focus must stay in the field, and what
  // was typed must stay, so no keystroke is lost. The page's code is held (./hold-scripts.ts) so this happens every time.
  await signIn(page, "/days/2024-10-11?card=size-acn");
  const release = await holdScripts(page);
  await page.goto("/days/2024-10-11?card=size-acn", { waitUntil: "commit" });
  await openForm(page);
  const reason = page.getByTestId("your-call").getByLabel("Reason, in a line");
  await reason.click();
  await page.keyboard.type("Results beat");
  await expect(page.locator("dialog.detail:modal")).toHaveCount(0); // the page's code has not run

  await release();
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(reason).toBeFocused();
  await page.keyboard.type(" and the sector is strong");
  await expect(reason).toHaveValue("Results beat and the sector is strong");
});

test("the base rate by the form follows the horizon picked, moves nothing, and is gone for a call it does not answer", async ({ page }) => {
  await signIn(page, "/days/2024-10-11?card=size-acn");
  await openNewest(page, "2024-10-11", "size-acn");
  const call = page.getByTestId("your-call");
  const visible = () => call.getByTestId("call-base-line").evaluateAll((ps) =>
    ps.filter((p) => getComputedStyle(p).visibility === "visible").map((p) => ({ h: p.getAttribute("data-horizon"), text: p.textContent })));
  const height = () => call.getByTestId("call-base").evaluate((e) => e.getBoundingClientRect().height);
  // The default horizon, 5 trading days.
  await expect(call.getByRole("radio", { name: "5 trading days" })).toBeChecked();
  expect(await visible()).toEqual([{ h: "5", text: expect.stringMatching(/^After 5 trading days, higher in \d+ of \d+ cases like this; over all days, \d+% of the time\.$/) }]);
  // The card's short form, just above, says the same words.
  await expect(page.getByTestId("trigger-short").getByRole("listitem").nth(1)).toHaveText((await visible())[0]!.text!);
  const h0 = await height();
  expect(h0).toBeGreaterThan(0);
  await call.getByRole("radio", { name: "20 trading days" }).check();
  expect((await visible()).map((v) => v.h)).toEqual(["20"]);
  expect(await height()).toBe(h0);
  // Against a benchmark, how often it rose is not how often it beat: no line.
  await call.getByRole("radio", { name: "Beats a benchmark" }).check();
  expect(await visible()).toEqual([]);
  expect(await height()).toBe(h0);
  await call.getByRole("radio", { name: "Up" }).check();
  expect((await visible()).map((v) => v.h)).toEqual(["20"]);
  // Out of the accessibility tree while hidden: one line is read.
  await expect(call.getByTestId("call-base").getByRole("paragraph")).toHaveCount(1);
  await expect(call.getByTestId("call-base").getByRole("paragraph")).toHaveText(/^After 20 trading days,/);
});

test("the pinned bar: Record your call takes the reader to the form, and while they are in it the bar is not pinned, with nothing moving", async ({ page }) => {
  await signIn(page, "/days/2024-12-03?card=volume-ktos");
  await openNewest(page, "2024-12-03", "volume-ktos");
  const sheet = page.getByTestId("detail-panel");
  await settled(page);
  const bar = sheet.getByTestId("why-bar");
  const position = () => bar.evaluate((e) => getComputedStyle(e).position);
  const callTop = () => sheet.getByTestId("your-call").evaluate((e) => (e as HTMLElement).offsetTop);
  await expect(bar).toBeInViewport();
  expect(await position()).toBe("sticky");
  const before = await callTop();
  await sheet.getByTestId("why-record").click();
  await expect(sheet.getByTestId("your-call").locator("input:focus")).toHaveCount(1);
  // The form from its title down: it once stood with the title behind the row with Close.
  await expect.poll(() => belowClose(page, ".card__call")).toBeGreaterThanOrEqual(0);
  expect(await position()).toBe("static");
  expect(await callTop()).toBe(before);
  await sheet.getByLabel("Reason, in a line").fill("A line");
  expect(await position()).toBe("static");
  await page.locator("#panel-title").focus();
  expect(await position()).toBe("sticky");
  expect(await callTop()).toBe(before);
});

// Pinned over the card's facts on a phone (card-bar.spec.ts has the same for a reader who can't record a call).
test("on a phone the pinned bar holds both ways forward, whole, in one row, and never covers what has the focus", async ({ page }, info) => {
  test.skip(info.project.name !== "live-desktop", "sets its own widths, 320 and 390");
  const card = "/days/2024-10-11?card=size-acn";
  await signIn(page, card);
  await expect(page.getByTestId("detail-panel")).toBeVisible();
  // The second day's brief was written by code, so its buttons promise no explanation, in words of their own.
  const words = [[card, "Name the cause first", "Show the explanation"], ["/days/2024-12-03?card=volume-ktos", "Record your call to see more", "Show the rest"]] as const;
  for (const [[card, ...names], [width, height]] of words.flatMap((w) => ([[320, 568], [390, 844]] as const).map((size) => [w, size] as const))) {
    await page.setViewportSize({ width, height });
    // Only a day that is not over offers the call in the bar, and only where the card asks no cause.
    const [, day, id] = /^\/days\/([\d-]+)\?card=(.+)$/.exec(card)!;
    await openNewest(page, day!, id!);
    const buttons = names.map((name) => ({ name, whole: true, thumb: true, px: 14 }));
    expect(await barOf(page), `${width}px`).toEqual({ height: expect.any(Number), rows: 1, buttons, sideways: 0 });
    expect((await barOf(page)).height, `${width}px`).toBeLessThanOrEqual(64);
    // No sentence of its own here: the first button says it.
    await expect(page.getByTestId("detail-panel").getByTestId("why-lead")).toHaveCount(0);
    if (width === 320) await focusClearOfBar(page, "320");
    await page.goto(card);
    await settled(page);
    await largeText(page);
    expect(await barOf(page), `${width}px, large text`).toEqual({ height: expect.any(Number), rows: expect.any(Number), buttons: buttons.map((b) => ({ ...b, px: 28 })), sideways: 0 });
    if (width === 320) {
      await largeTextAsSet(page);
      await focusClearOfBar(page, "320, large text");
    }
  }
  // Held sideways the screen is short: two buttons one under the other reached Close at the head of the sheet.
  for (const [width, height] of [[844, 390], [667, 375], [568, 320]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(card);
    await settled(page);
    await largeText(page);
    expect(await closeFree(page), `${width}px, sideways, large text`).toEqual([true, true, true]);
  }
});

test("with no calls yet, Your calls says how to make one and links to the latest day's cards", async ({ page }) => {
  await signIn(page, "/days/2024-10-11?card=size-acn");
  // For this sign-in only, the stand-in answers no calls (tests/e2e/mock-supabase.mjs, /mock/calls-scenario).
  const r = await page.request.post(`${LIVE_MOCK}/mock/calls-scenario?name=empty`, auth(await accessToken(page)));
  expect(r.status()).toBe(204);

  await page.goto("/calls");
  const empty = page.getByTestId("calls-empty");
  await expect(empty).toHaveText("No calls yet. Open a flagged card on the newest day and record your call before reading why. Start with the latest day’s cards");
  await expect(page.getByTestId("calls")).toHaveCount(0);
  await expect(page.getByTestId("call-row")).toHaveCount(0);
  await expectNoA11yViolations(page);

  const link = empty.getByRole("link", { name: "Start with the latest day’s cards", exact: true });
  await expect(link).toHaveAttribute("href", "/");
  await link.click();
  await expect(page).toHaveURL(/^http:\/\/localhost:\d+\/$/);
});

test("where code wrote the day, its tiles do not repeat that no cause is given, and the last card leads to the releases, opened", async ({ page }, { project }) => {
  test.skip(project.name === "live-dark", "nothing here depends on the colours");
  await signIn(page, "/days/2024-12-03?card=volume-ktos");
  await page.goto("/days/2024-12-03");
  const none = "this brief was written by code.";
  await expect(page.getByTestId("brief")).toContainText(none);
  await expect(page.locator("article.tile").filter({ hasText: none })).toHaveCount(0);
  const cards = await page.locator("[data-day]").evaluate((d) => JSON.parse(d.getAttribute("data-day-cards")!) as string[]);
  await page.evaluate((ids) => localStorage.setItem("mca.revealed", JSON.stringify({ "2024-12-03": ids })), cards);
  await page.goto(`/days/2024-12-03?card=${cards[0]}`);
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  await expect(page.getByTestId("releases")).not.toHaveAttribute("open", "");
  await page.getByTestId("last-card").getByRole("link", { name: "This day’s releases" }).click();
  await expect(page.locator("dialog.detail")).toHaveCount(0);
  await expect(page.getByTestId("events-band")).toBeVisible();
  await expect(page.getByTestId("releases-summary")).toBeFocused();
  await landsBelowMenu(page.getByTestId("releases-summary"));
});
