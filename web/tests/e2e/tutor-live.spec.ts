import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// The tutor in live mode, on 3120, against the stand-in for Supabase with the chat tables (54402) and the fake
// Anthropic API (54401): no real model, no key. One shared conversation store, so the tests run in order and each
// starts from an empty one.
test.describe.configure({ mode: "serial" });

const MOCK = "http://127.0.0.1:54402";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

async function expectNoA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function signIn(page: Page, from: string) {
  await page.goto(from);
  await page.getByLabel("Email address").fill("owner@example.com");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Six-digit code").fill("246810");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByTestId("tutor")).toHaveAttribute("data-state", "ready");
}

async function seed(page: Page, name: "archived" | "quiz" | "quiz-archived" | "view"): Promise<string> {
  const r = await page.request.post(`${MOCK}/mock/tutor-seed?name=${name}`);
  return ((await r.json()) as { thread: string }).thread;
}

const quiz = (page: Page) => page.getByTestId("tutor-quiz");

const status = (page: Page) => page.getByRole("status");
const composer = (page: Page) => page.getByLabel("Ask about the markets or a day");

test.beforeEach(async ({ page }) => {
  await page.request.post(`${MOCK}/mock/tutor-reset`);
});

test("a new conversation: a starter fills the box, the answer streams in, and the conversation is stored and listed", async ({ page }) => {
  await signIn(page, "/tutor");
  await expect(page.getByRole("heading", { level: 2, name: "Conversations" })).toBeVisible();
  await expect(page.getByText("None yet.")).toBeVisible();
  const starters = page.locator(".tutor-starter");
  await expect(starters).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await expectNoA11yViolations(page);

  // A starter only fills the box; nothing is sent until the owner sends it.
  await starters.first().click();
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue(/^What moved markets on the latest day/);
  const asked = await page.request.get("http://127.0.0.1:54401/__requests");
  const before = ((await asked.json()) as unknown[]).length;

  // Enter adds a line; Ctrl+Enter sends.
  await composer(page).fill("What moved on the latest day?");
  await composer(page).press("Enter");
  await expect(composer(page)).toHaveValue("What moved on the latest day?\n");
  await composer(page).fill("What moved on the latest day? [[fake:stall=1500]]");
  await composer(page).press("Control+Enter");

  // While it streams: the owner's words, the start of the answer, Stop, and the live region's one line.
  await expect(page.getByRole("article", { name: "You" })).toContainText("What moved on the latest day?");
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(status(page)).toHaveText("Tutor is answering…");
  await expect(page.getByRole("article", { name: "Tutor" })).toContainText("Fake");
  await expect(composer(page)).toHaveValue("");

  // Done: the stored answer, the conversation's own address, and its entry in the list.
  await expect(status(page)).toHaveText("Answer ready");
  await expect(page.getByRole("article", { name: "Tutor" })).toHaveText(/Fake answer\./);
  await expect(page).toHaveURL(/\/tutor\?thread=[0-9a-f-]{36}$/);
  const entry = page.getByRole("navigation", { name: "Conversations" }).getByRole("link", { name: /What moved on the latest day/ });
  await expect(entry).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  const after = ((await (await page.request.get("http://127.0.0.1:54401/__requests")).json()) as unknown[]).length;
  expect(after).toBeGreaterThan(before);

  // The record is the server's: a reload shows the same conversation, with no tool or context rows.
  await page.reload();
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(page.getByRole("article", { name: "Tutor" })).toHaveText(/Fake answer\./);
  await expectNoA11yViolations(page);

  // The next message goes into the same conversation.
  await composer(page).fill("And why?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("article")).toHaveCount(4);
  await expect(page.getByRole("navigation", { name: "Conversations" }).getByRole("link", { name: /What moved/ })).toHaveCount(1);
});

test("Stop: the answer stops showing, the page says so, and the box is ready again", async ({ page }) => {
  await signIn(page, "/tutor");
  await composer(page).fill("Tell me slowly [[fake:stall=4000]]");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByTestId("tutor-note")).toHaveText("Stopped.");
  await expect(status(page)).toHaveText("Stopped");
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
});

test("a second send while the first is on its way posts nothing more (c1)", async ({ page }) => {
  await signIn(page, "/tutor");
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/tutor/api/turn") posts.push(r.url());
  });
  await composer(page).fill("Once only [[fake:stall=1500]]");
  // Two Ctrl+Enter presses in the same tick, before the page can redraw, then the form submitted twice more.
  await composer(page).evaluate((el) => {
    for (let i = 0; i < 2; i++) el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    const form = el.closest("form")!;
    form.requestSubmit();
    form.requestSubmit();
  });
  await composer(page).press("Control+Enter");
  await expect(status(page)).toHaveText("Answer ready");
  expect(posts).toHaveLength(1);
  await expect(page.getByRole("article", { name: "You" })).toHaveCount(1);
});

test("a reload while the answer is on its way: the server finishes and stores it, and nothing offers to send it again (c3)", async ({ page }) => {
  await signIn(page, "/tutor");
  await composer(page).fill("Survive a reload [[fake:stall=2500]]");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("article", { name: "Tutor" })).toContainText("Fake");
  await page.reload();

  // The conversation was stored before the answer began, so the list has it; it holds the owner's words once.
  const entry = page.getByRole("navigation", { name: "Conversations" }).getByRole("link", { name: /Survive a reload/ });
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(page.getByRole("article", { name: "You" })).toHaveCount(1);
  await expect(page.getByRole("article", { name: "You" })).toContainText("Survive a reload");
  await expect(composer(page)).toHaveValue("");

  // The server read the answer to its end after the tab let go: it shows once stored.
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("article", { name: "Tutor" })).toHaveText(/Fake answer\./, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByRole("article", { name: "You" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /resend|again|retry/i })).toHaveCount(0);
});

test("a save the owner asked for shows as a card under the answer", async ({ page }) => {
  await signIn(page, "/tutor");
  const words = "I think gold rises when real yields fall";
  await composer(page).fill(`Remember this: ${words}. [[fake:call=remember:${b64({ kind: "view", text: words })}]]`);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("list", { name: "Saved this turn" })).toContainText(`Saved as a view: ${words}`);
  await expect(status(page)).toHaveText("Answer ready");
  // The card stays when the new conversation gets its address.
  await expect(page).toHaveURL(/thread=/);
  await expect(page.getByRole("list", { name: "Saved this turn" })).toBeVisible();

  // Undo retires it at once and says so where the button was, keeping focus there.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("tutor-undone")).toHaveText("Undone");
  await expect(page.getByTestId("tutor-undone")).toBeFocused();
  await page.getByRole("link", { name: "What the tutor remembers" }).click();
  await expect(page.getByTestId("tutor-memory-empty")).toBeVisible();
});

test("the memory page lists what the tutor remembers by kind; Retire asks first, and Keep it changes nothing", async ({ page }) => {
  await signIn(page, "/tutor");
  await seed(page, "view");
  await page.goto("/tutor/memory");
  await expect(page.getByRole("heading", { level: 1, name: "What the tutor remembers" })).toBeVisible();
  const views = page.getByRole("region", { name: "Your views" });
  await expect(views.getByTestId("tutor-mem")).toHaveCount(1);
  await expect(views).toContainText("Long Treasuries rally into the first cut");
  await expect(views).toContainText("You’d change your mind if: A hot core print in January");
  await expect(views).toContainText("Check by Dec 1, 2024.");
  await expectNoA11yViolations(page);

  const retire = page.getByRole("button", { name: "Retire: Long Treasuries rally into the first cut" });
  await retire.click();
  const ask = page.getByRole("group", { name: "Retiring can’t be undone. The tutor won’t use this again." });
  await expect(ask).toBeFocused();
  await expectNoA11yViolations(page);
  await ask.getByRole("button", { name: "Keep it" }).click();
  await expect(retire).toBeFocused();
  await expect(views.getByTestId("tutor-mem")).toHaveCount(1);

  await retire.click();
  await page.getByRole("button", { name: "Retire it" }).click();
  await expect(page.getByTestId("tutor-memory-empty")).toBeVisible();
  // Retired is retired: the quiz no longer asks about it.
  await page.goto("/tutor");
  await page.getByRole("button", { name: "Quiz me" }).click();
  await expect(quiz(page).locator(".tutor-quiz__about")).not.toHaveText("About one of your saved views");
});

test("Archive asks first, then leaves the conversation readable and closed; an open quiz offers no Archive", async ({ page }) => {
  await signIn(page, "/tutor");
  await composer(page).fill("What moved on the latest day?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(status(page)).toHaveText("Answer ready");
  await expect(page).toHaveURL(/thread=/);
  await page.getByRole("button", { name: "Archive this conversation" }).click();
  await expect(page.getByRole("group", { name: "Archiving can’t be undone. The conversation stays readable." })).toBeFocused();
  await page.getByRole("button", { name: "Archive it" }).click();
  await expect(page.getByTestId("tutor-archived")).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  await expect(page.getByRole("article", { name: "Tutor" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Archive this conversation" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Conversations" }).getByText("Archived")).toBeVisible();

  await seed(page, "quiz");
  await page.goto("/tutor");
  await page.getByRole("link", { name: "Go to the quiz" }).first().click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
  await expect(page.getByTestId("tutor-archive")).toHaveCount(0);
});

test("an archived conversation holding an open quiz still offers Skip, which reopens chat (s1)", async ({ page }) => {
  await signIn(page, "/tutor");
  const thread = await seed(page, "quiz-archived");
  await page.goto(`/tutor?thread=${thread}`);
  await expect(page.getByTestId("tutor-quiz-archived")).toBeVisible();
  await expect(page.getByLabel("Your answer", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Skip this quiz" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "skipped");
  await page.goto("/tutor");
  await expect(composer(page)).toBeVisible();
});

test("an archived conversation is read-only and says how to go on", async ({ page }) => {
  await signIn(page, "/tutor");
  const id = await seed(page, "archived");
  await page.goto(`/tutor?thread=${id}`);
  await expect(page.getByRole("article", { name: "Tutor" }).getByRole("link", { name: "Dec 3, 2024" })).toHaveAttribute("href", "/days/2024-12-03");
  await expect(composer(page)).toHaveCount(0);
  await expect(page.getByTestId("tutor-archived")).toContainText("This conversation is archived. Start a new one.");
  await expect(page.getByRole("navigation", { name: "Conversations" }).getByText("Archived")).toBeVisible();
  await page.getByTestId("tutor-archived").getByRole("link", { name: "Start a new conversation" }).click();
  await expect(composer(page)).toBeVisible();
});

test("while a quiz is open, chat is closed everywhere, with a way to the quiz", async ({ page }) => {
  await signIn(page, "/tutor");
  await seed(page, "quiz");
  await page.goto("/tutor");
  await expect(composer(page)).toHaveCount(0);
  await expect(page.locator(".tutor-starter")).toHaveCount(0);
  const lock = page.getByTestId("tutor-quiz-lock");
  await expect(lock).toContainText("Answer or skip the open quiz first.");
  await lock.getByRole("link", { name: "Go to the quiz" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
  await expect(page.getByTestId("tutor-quiz-question")).toContainText("What moved them, and why?");
  await expect(composer(page)).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test("Quiz me asks a due view first, then a day; the day stays unlinked while open; skipping reopens chat", async ({ page }) => {
  await signIn(page, "/tutor");
  await seed(page, "view");
  await page.goto("/tutor");
  const fake = async () => ((await (await page.request.get("http://127.0.0.1:54401/__requests")).json()) as unknown[]).length;
  const before = await fake();

  // A view whose check-by date has come is asked before any day. No model call sets a question.
  await page.getByRole("button", { name: "Quiz me" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
  await expect(page).toHaveURL(/\/tutor\?thread=/);
  await expect(quiz(page).locator(".tutor-quiz__about")).toHaveText("About one of your saved views");
  await expect(page.getByTestId("tutor-quiz-question")).toContainText("you said: “Long Treasuries rally into the first cut”.");
  await expect(page.getByTestId("tutor-quiz-question")).toContainText("Does the view still hold?");
  await expect(page.getByRole("button", { name: "Quiz me" })).toHaveCount(0);
  await expectNoA11yViolations(page);

  // An answer needs words and a confidence; the form says so without sending.
  await page.getByLabel("Your answer", { exact: true }).fill("Still holds.");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(page.getByTestId("tutor-quiz-note")).toHaveText("Write an answer, and say how sure you are of it, 0 to 100.");

  await page.getByRole("button", { name: "Skip this quiz" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "skipped");
  await expect(page.getByTestId("tutor-quiz-skipped")).toHaveText("Skipped. This one won’t be asked again.");
  await expect(page.getByLabel("Your answer", { exact: true })).toHaveCount(0);

  // Chat is open again, and the next quiz is a day: hinted, and its page not linked until it's answered.
  await page.goto("/tutor");
  await expect(composer(page)).toBeVisible();
  await page.getByRole("button", { name: "Quiz me" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
  await expect(quiz(page).locator(".tutor-quiz__about")).toHaveText(/^About \w+, \w+ \d+, \d{4}$/);
  await expect(quiz(page).locator(".tutor-quiz__about a")).toHaveCount(0);
  await expect(quiz(page).locator(".tutor-quiz__hint")).toHaveText("Best answered before you read this day’s brief.");
  expect(await fake()).toBe(before);

  // From another conversation, the button becomes the way back to this quiz.
  await page.goto("/tutor");
  await expect(page.getByRole("button", { name: "Quiz me" })).toHaveCount(0);
  await page.getByRole("link", { name: "Go to the quiz" }).first().click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
});

test("the tutor's pages carry a nonce policy, every script has the nonce, and nothing the pages do is refused", async ({ page }) => {
  const refused: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy/i.test(m.text())) refused.push(m.text());
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => console.error(`Content Security Policy: ${e.violatedDirective} ${e.blockedURI}`));
  });
  await signIn(page, "/tutor");
  const res = await page.request.get("/tutor");
  const csp = res.headers()["content-security-policy"] ?? "";
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  expect(nonce).toBeTruthy();
  expect(csp).not.toContain("unsafe-inline");
  // Each load gets its own nonce, and every script the server sends carries this one. Scripts those load later
  // are allowed by 'strict-dynamic', and any refusal would show below.
  const again = (await page.request.get("/tutor")).headers()["content-security-policy"] ?? "";
  expect(again).not.toBe(csp);
  const tags = (await res.text()).match(/<script\b[^>]*>/g) ?? [];
  expect(tags.length).toBeGreaterThan(0);
  expect(tags.filter((t) => !t.includes(`nonce="${nonce}"`))).toEqual([]);
  await page.reload();

  // A turn that streams, a save card, the memory page and a quiz: all within the policy. The policy has no
  // 'unsafe-inline' for styles, so no element on these pages may carry a style attribute, in the server's HTML or
  // in the page as it stands; checked at each step. (The graded result joins this when the answer route lands.)
  const noStyleAttributes = async (where: string) => {
    // In the page as it stands, leaving out only Next's route announcer: Next creates it in the browser and styles it
    // through style.cssText, which the policy allows (it refuses style attributes in markup, not the CSSOM).
    const styled = await page.evaluate(() =>
      [...document.querySelectorAll("[style]")].filter((e) => e.localName !== "next-route-announcer").map((e) => e.outerHTML.slice(0, 120)),
    );
    expect(styled, where).toEqual([]);
    expect(((await (await page.request.get(page.url())).text()).match(/<[^>]+\sstyle=/g) ?? []), where).toEqual([]);
  };
  await noStyleAttributes("empty conversation");
  await composer(page).fill(`Remember this: gold rises when real yields fall. [[fake:call=remember:${b64({ kind: "view", text: "gold rises when real yields fall" })}]]`);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(status(page)).toHaveText("Answer ready");
  await expect(page.getByRole("list", { name: "Saved this turn" })).toBeVisible();
  await noStyleAttributes("a streamed answer and a save card");
  await page.goto("/tutor/memory");
  await expect(page.getByTestId("tutor-mem")).toHaveCount(1);
  await page.getByRole("button", { name: "Retire" }).click();
  await expect(page.getByRole("button", { name: "Retire it" })).toBeVisible();
  await noStyleAttributes("the memory page with a confirm step open");
  await page.getByRole("button", { name: "Keep it" }).click();
  await page.goto("/tutor");
  await page.getByRole("button", { name: "Quiz me" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
  await noStyleAttributes("an open quiz");
  expect(refused).toEqual([]);

  // Scoped: other pages don't get it.
  expect((await page.request.get("/days")).headers()["content-security-policy"]).toBeUndefined();
});

test("the owner reaches the tutor from every page: the nav on a wide screen, the header row on a phone", async ({ page }) => {
  await signIn(page, "/tutor");
  const nav = page.getByRole("navigation", { name: "Pages" });
  await expect(nav.getByRole("link", { name: "Tutor" })).toHaveAttribute("aria-current", "page");
  await page.goto("/days");
  await nav.getByRole("link", { name: "Tutor" }).click();
  await expect(page.getByTestId("tutor")).toHaveAttribute("data-state", "ready");
  await page.goto("/tutor/memory");
  await expect(nav.getByRole("link", { name: "Tutor" })).toHaveAttribute("aria-current", "page");

  await page.setViewportSize({ width: 320, height: 720 });
  for (const path of ["/days", "/tutor"]) {
    await page.goto(path);
    await expect(nav.getByRole("link", { name: "Tutor" })).toBeHidden();
    await expect(page.getByTestId("tutor-link")).toBeVisible();
    await expect(page.getByTestId("calls-link")).toBeVisible();
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(wide, path).toBe(false);
  }
  await expect(page.getByTestId("tutor-link")).toHaveAttribute("aria-current", "page");
  await expectNoA11yViolations(page);
});

test("a conversation about a day says which; an unknown conversation says it isn't here", async ({ page }) => {
  await signIn(page, "/tutor?day=2024-12-03");
  await expect(page.getByTestId("tutor-about")).toHaveText("This conversation is about Dec 3, 2024.");
  await page.goto("/tutor?thread=22222222-2222-4222-8222-222222222222");
  await expect(page.getByTestId("tutor-missing")).toHaveText("That conversation isn’t here. Start a new one.");
});

test("at 320 pixels and in the dark scheme: no sideways scroll, and axe is clean", async ({ page }) => {
  await signIn(page, "/tutor");
  await composer(page).fill("A long question about how a hotter inflation print reaches the two-year Treasury yield and the dollar index");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(status(page)).toHaveText("Answer ready");
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 320, height: 720 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(wide).toBe(false);
    await expectNoA11yViolations(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await expectNoA11yViolations(page);
  }
});

/** True when the first element comes before the second in the page. */
const before = (page: Page, a: string, b: string) =>
  page.evaluate(({ x, y }) => Boolean(document.querySelector(x)!.compareDocumentPosition(document.querySelector(y)!) & Node.DOCUMENT_POSITION_FOLLOWING), { x: a, y: b });

test("a day page offers the owner a quiz before the story and a question after it; once asked, the quiz isn't offered again", async ({ page }) => {
  await signIn(page, "/tutor");
  await page.goto("/days/2024-12-03");
  const offer = page.getByTestId("day-quiz");
  const button = offer.getByRole("button", { name: "Quiz me on this day" });
  await expect(offer).toHaveAttribute("data-quiz-offer", "offer");
  await expect(button).toHaveAccessibleDescription("Best answered before you read the story: it asks what you think happened, and why.");
  // Above the story, since after reading it the quiz is no test; the ask link after it, where questions come up.
  expect(await before(page, '[data-testid="day-quiz"]', '[data-testid="brief"]')).toBe(true);
  const ask = page.getByTestId("day-ask").getByRole("link", { name: "Ask about this day" });
  await expect(ask).toHaveAttribute("href", "/tutor?day=2024-12-03");
  expect(await before(page, '[data-testid="cards"]', '[data-testid="day-ask"]')).toBe(true);
  expect(await before(page, '[data-testid="day-ask"]', '[data-testid="reference"]')).toBe(true);
  await expectNoA11yViolations(page);

  // A day with no written brief shown: no record to grade against, so no quiz; asking still works.
  await page.goto("/days/2023-12-19");
  await expect(page.getByTestId("day-quiz")).toHaveCount(0);
  await expect(page.getByTestId("day-ask")).toBeVisible();

  await page.goto("/days/2024-12-03");
  await ask.click();
  await expect(page.getByTestId("tutor-about")).toHaveText("This conversation is about Dec 3, 2024.");

  await page.goto("/days/2024-12-03");
  await button.click();
  await expect(page).toHaveURL(/\/tutor\?thread=[0-9a-f-]{36}$/);
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
  const thread = new URL(page.url()).searchParams.get("thread");

  // Asked: not offered again. On another day, a link to the open quiz instead of a button that would be refused.
  await page.goto("/days/2024-12-03");
  await expect(page.getByTestId("day-quiz")).toHaveCount(0);
  await page.goto("/days/2024-10-11");
  await expect(offer).toHaveAttribute("data-quiz-offer", "open");
  await expect(offer).toContainText("You have a quiz open. Finish or skip it first to take one on this day.");
  await expect(offer.getByRole("button")).toHaveCount(0);
  await offer.getByRole("link", { name: "Go to the quiz" }).click();
  await expect(page).toHaveURL(`/tutor?thread=${thread}`);
});

for (const who of ["an invited reader", "the guest"] as const) {
  test(`a day page offers ${who} nothing from the tutor`, async ({ page }) => {
    await page.goto("/days/2024-12-03");
    if (who === "the guest") {
      const block = page.getByTestId("guest-sign-in");
      await block.getByLabel("Guest password").fill("  correct horse battery  ");
      await block.getByRole("button", { name: "Enter as guest" }).click();
    } else {
      await page.getByRole("button", { name: "Continue with Google" }).click();
      await page.getByRole("link", { name: "reader@example.com" }).click();
    }
    await expect(page.getByRole("heading", { level: 1, name: "Tuesday, December 3, 2024" })).toBeVisible();
    await expect(page.getByTestId("brief")).toBeVisible();
    await expect(page.getByTestId("day-quiz")).toHaveCount(0);
    await expect(page.getByTestId("day-ask")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Quiz me on this day" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Ask about this day" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Tutor", exact: true })).toHaveCount(0);
  });
}
