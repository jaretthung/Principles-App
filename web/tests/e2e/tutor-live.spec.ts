import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { codeHolds } from "./settled";

// The tutor in live mode, on 3120, against the stand-in for Supabase with the chat tables (3134) and the fake
// Anthropic API (3133): no real model, no key. One shared conversation store, so the tests run in order and each
// starts from an empty one.
test.describe.configure({ mode: "serial" });

const MOCK = "http://127.0.0.1:3134";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

/**
 * Axe checks the page has a title. After a client-side navigation (a link, a sign-in, a new conversation's address) Next
 * commits the new page's title a moment after its content, with no title in between, so this waits for the title first.
 * Every page's title ends in the app's name; a page that never gets one still fails here.
 */
async function expectNoA11yViolations(page: Page) {
  await expect(page).toHaveTitle(/ \| Market Close Analyst$/);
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
/** Every quiz item the stand-in holds: kind, key and how far it got. */
const items = async (page: Page) =>
  (await (await page.request.get(`${MOCK}/mock/tutor-items`)).json()) as { subject_kind: string; subject_key: string; state: string }[];
/** Today in New York, YYYY-MM-DD: the day a view quiz's key carries. */
const nyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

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
  const asked = await page.request.get("http://127.0.0.1:3133/__requests");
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
  const after = ((await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as unknown[]).length;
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

const STOPPED = "Stopped. The tutor may still finish this answer; reload to see it.";
const turnPosts = (page: Page) => {
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/tutor/api/turn") posts.push(r.url());
  });
  return posts;
};

/** Keeps the page's code away until the returned function is called: until then the page is the server's HTML. */
async function holdCode(page: Page): Promise<() => void> {
  let go!: () => void;
  const gate = new Promise<void>((done) => { go = done; });
  await page.route("**/_next/static/**/*.js", async (route) => { await gate; await route.continue(); });
  return go;
}
/** Every request of the page from now on that is not a plain read, as path and body. */
function sent(page: Page): { path: string; body: unknown }[] {
  const out: { path: string; body: unknown }[] = [];
  page.on("request", (q) => { if (q.method() !== "GET") out.push({ path: new URL(q.url()).pathname, body: q.postDataJSON() }); });
  return out;
}

test("words typed before the page's code: 0 requests when it arrives, Send comes alive, and one press sends them once", async ({ page }) => {
  await signIn(page, "/tutor");
  const go = await holdCode(page);
  const out = sent(page);
  await page.goto("/tutor", { waitUntil: "commit" });
  const starters = page.locator(".tutor-starter"), send = page.getByRole("button", { name: "Send" });
  await expect(starters).toHaveCount(3);
  const quizMe = page.getByRole("button", { name: "Quiz me" });
  for (const s of [...await starters.all(), quizMe]) await expect(s).toBeDisabled();
  await composer(page).pressSequentially("Why did yields fall?");
  await expect(send).toBeDisabled();
  // A press on a greyed button is dropped, not kept for later.
  await starters.first().click({ force: true });
  await send.click({ force: true });
  await quizMe.click({ force: true });

  go();
  await codeHolds(composer(page));
  await expect(send).toBeEnabled();
  for (const s of [...await starters.all(), quizMe]) await expect(s).toBeEnabled();
  await expect(composer(page)).toHaveValue("Why did yields fall?");
  expect(out, "sent by the arrival").toEqual([]);

  await send.click();
  await expect(status(page)).toHaveText("Answer ready");
  expect(out).toEqual([{ path: "/tutor/api/turn", body: { text: "Why did yields fall?" } }]);
});

test("a quiz answered before the page's code: 0 requests when it arrives, and one press sends the answer and its confidence", async ({ page }) => {
  await signIn(page, "/tutor");
  const { thread } = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz-day&day=2023-12-19&reasoning=0`)).json()) as { thread: string };
  const go = await holdCode(page);
  const out = sent(page);
  await page.goto(`/tutor?thread=${thread}`, { waitUntil: "commit" });
  const answer = page.getByLabel("Your answer", { exact: true }), sure = page.getByLabel("How sure are you of your answer, 0 to 100?");
  await answer.pressSequentially("Long bonds fell.");
  await sure.pressSequentially("70");
  const send = page.getByRole("button", { name: "Send my answer" });
  await expect(send).toBeDisabled();

  go();
  await codeHolds(answer);
  await expect(send).toBeEnabled();
  await expect(answer).toHaveValue("Long bonds fell.");
  await expect(sure).toHaveValue("70");
  expect(out, "sent by the arrival").toEqual([]);

  await send.click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "graded");
  expect(out).toEqual([{ path: "/tutor/api/quiz/answer", body: { thread, answer: "Long bonds fell.", confidence: 70 } }]);
});

test("Back to words left in the box: they are there, Send is alive, 0 requests; spaces alone keep it greyed, and a press inside the site shows no greyed button", async ({ page }) => {
  await signIn(page, "/tutor");
  const out = sent(page);
  const send = page.getByRole("button", { name: "Send" });
  for (const [words, alive] of [["What moved the dollar?", true], ["   ", false]] as const) {
    await page.goto("/tutor");
    await codeHolds(composer(page));
    await composer(page).fill(words);
    await page.goto("/days");
    await page.goBack();
    await expect(composer(page)).toHaveValue(words);
    await codeHolds(composer(page));
    await expect(send).toBeEnabled({ enabled: alive });
  }
  expect(out, "sent by coming back").toEqual([]);

  // Drawn in the browser, Quiz me and the suggested questions are live from their first drawing: greyed is for a page without its code.
  await page.goto("/days");
  const link = page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Tutor" });
  await codeHolds(link);
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    const look = () => document.querySelectorAll<HTMLButtonElement>(".tutor-starter, .tutor-quiz-start").forEach((b) => seen.push(b.disabled ? "greyed" : "live"));
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
  });
  await link.click();
  await expect(page.locator(".tutor-starter, button.tutor-quiz-start")).toHaveCount(4);
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(seen.length).toBeGreaterThan(0);
  expect(new Set(seen)).toEqual(new Set(["live"]));
});

test("Stop: the answer stops showing, the page says it may still finish, Reload is offered, and the box is ready again", async ({ page }) => {
  await signIn(page, "/tutor");
  await composer(page).fill("Tell me slowly [[fake:stall=4000]]");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByTestId("tutor-note")).toHaveText(STOPPED);
  await expect(status(page)).toHaveText(STOPPED);
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  await expect(composer(page)).toHaveValue("");
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
});

// s1 (planner 19:23Z 12-09). This test replaces 90d292c's, which expected the words back in the box after a Stop.
test("Stop before the server answers at all: one request, the box stays empty, the words shown as sent, and Reload only reads", async ({ page }) => {
  await signIn(page, "/tutor");
  // Held in the browser, never answered: Stop always lands before any reply.
  await page.route("**/tutor/api/turn", () => {});
  const posts = turnPosts(page);
  await composer(page).fill("Stop me at once");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByTestId("tutor-note")).toHaveText(STOPPED);
  await expect(status(page)).toHaveText(STOPPED);
  // Not put back: the route may have stored it and be answering it, and sending it again would pay for a second turn.
  await expect(composer(page)).toHaveValue("");
  await expect(page.getByRole("article", { name: "You" }).last()).toContainText("Stop me at once");
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  // The click that stopped it must not also send it: nothing more goes out.
  await page.waitForTimeout(500);
  expect(posts).toHaveLength(1);

  // Reload re-reads the conversation and asks the turn route nothing.
  const reads: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "GET" && new URL(r.url()).pathname === "/tutor") reads.push(r.url());
  });
  await page.getByRole("button", { name: "Reload" }).click();
  await expect.poll(() => reads.length).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(posts).toHaveLength(1);
  await page.unroute("**/tutor/api/turn");
});

test("a refusal the route sends before storing anything puts the words back; one that doesn't say keeps them out and offers Reload", async ({ page }) => {
  await signIn(page, "/tutor");
  await page.route("**/tutor/api/turn", (r) =>
    r.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, reason: "quiz_open" }) }),
  );
  await composer(page).fill("Refused before anything was stored");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByTestId("tutor-note")).toHaveText("Answer or skip the open quiz first.");
  await expect(composer(page)).toHaveValue("Refused before anything was stored");
  await expect(page.getByRole("button", { name: "Reload" })).toHaveCount(0);
  await page.unroute("**/tutor/api/turn");

  await page.route("**/tutor/api/turn", (r) =>
    r.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ ok: false, reason: "store_failed" }) }),
  );
  await page.getByRole("button", { name: "Send" }).click();
  const unsure = "Something went wrong before the tutor replied. Reload to see whether your message was saved.";
  await expect(page.getByTestId("tutor-note")).toHaveText(unsure);
  await expect(status(page)).toHaveText(unsure);
  await expect(composer(page)).toHaveValue("");
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  await page.unroute("**/tutor/api/turn");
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
  const memory = ((await (await page.request.post(`${MOCK}/mock/tutor-seed?name=view`)).json()) as { memory: string }).memory;
  await page.goto("/tutor");
  const fake = async () => ((await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as unknown[]).length;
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
  // A view is asked again about monthly while it is kept, skipped or not (planner 18:00Z 12-09).
  await expect(page.getByTestId("tutor-quiz-skipped")).toHaveText("Skipped. The tutor will ask you about this view again in about a month.");
  await expect(page.getByLabel("Your answer", { exact: true })).toHaveCount(0);
  // Its key is the memory and the New York day it was asked, so a later ask is a new subject.
  expect(await items(page)).toEqual([{ subject_kind: "view", subject_key: `${memory}@${nyToday()}`, state: "skipped" }]);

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
  // The titles quiz_ask stored: the view by the day it was saved, the day by its date.
  await expect(page.locator(".tutor-list__title", { hasText: "Quiz: your view from Friday, November 1, 2024" })).toHaveCount(1);
  await expect(page.locator(".tutor-list__title", { hasText: /^Quiz: \w+day, \w+ \d+, \d{4}$/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Quiz me" })).toHaveCount(0);
  await page.getByRole("link", { name: "Go to the quiz" }).first().click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
});

test("a kept view is asked again once its last quiz, graded or skipped, is 30 days old; not sooner, and not while answered", async ({ page }) => {
  await signIn(page, "/tutor");
  const seedQuizzed = async (days: number, end: "graded" | "skipped" | "answered") =>
    ((await (await page.request.post(`${MOCK}/mock/tutor-seed?name=view-quizzed&days=${days}&end=${end}`)).json()) as { memory: string }).memory;
  const quizMe = async () => {
    await page.goto("/tutor");
    await page.getByRole("button", { name: "Quiz me" }).click();
    await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
    return (await quiz(page).locator(".tutor-quiz__about").textContent()) ?? "";
  };

  // Graded 31 days ago: asked again, under a new key for today. (This reads the graded state through the
  // answers and grades of the view's items: the in.() reads.)
  const old = await seedQuizzed(31, "graded");
  expect(await quizMe()).toBe("About one of your saved views");
  expect((await items(page)).filter((i) => i.state === "open")).toEqual([{ subject_kind: "view", subject_key: `${old}@${nyToday()}`, state: "open" }]);
  await page.getByRole("button", { name: "Skip this quiz" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "skipped");

  // Skipped 31 days ago: the same.
  await page.request.post(`${MOCK}/mock/tutor-reset`);
  await seedQuizzed(31, "skipped");
  expect(await quizMe()).toBe("About one of your saved views");
  await page.getByRole("button", { name: "Skip this quiz" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "skipped");

  // Graded last week, or answered and never graded however long ago: not asked; the picker goes on to a day.
  for (const [days, end] of [[7, "graded"], [45, "answered"]] as const) {
    await page.request.post(`${MOCK}/mock/tutor-reset`);
    await seedQuizzed(days, end);
    expect(await quizMe(), `${days} ${end}`).toMatch(/^About \w+, \w+ \d+, \d{4}$/);
    expect((await items(page)).filter((i) => i.subject_kind === "view")).toHaveLength(1);
    await page.getByRole("button", { name: "Skip this quiz" }).click();
    await expect(quiz(page)).toHaveAttribute("data-quiz-state", "skipped");
  }
});

// lib/turned.ts puts a sheet of its own on every page, this one included, whose policy refuses any style without a nonce.
test("the tutor's page allows the sheet that follows a turned phone: nothing refused, nothing thrown, at load and after a turn", async ({ page }) => {
  const wrong: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) wrong.push(m.text()); });
  page.on("pageerror", (e) => wrong.push(String(e)));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => console.error(`Content Security Policy: ${e.violatedDirective} ${e.blockedURI}`));
  });
  await signIn(page, "/tutor");
  await page.setViewportSize({ width: 390, height: 844 });
  // Its own address, loaded whole: a page reached by a link keeps the policy of the page before.
  const res = await page.goto("/tutor");
  expect(res!.headers()["content-security-policy"]).toMatch(/style-src 'self' 'nonce-/);
  const turned = () => page.evaluate(() => getComputedStyle(document.querySelector("main")!).getPropertyValue("--turned").trim());
  await expect.poll(turned).toBe("0");
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(turned).toBe("1");
  await page.setViewportSize({ width: 844, height: 340 }); // the address bar: a change of height alone
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(turned).toBe("2");
  expect(wrong).toEqual([]);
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
  // in the page as it stands; checked at each step, the graded result included (c1).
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
  await page.getByLabel("Your answer", { exact: true }).fill("Rates fell after the jobs report.");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("40");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "graded");
  await expect(page.getByTestId("tutor-grade")).toBeVisible();
  await noStyleAttributes("a graded quiz");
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
    // Both phone header links carry the pending mark (unit 8a, components/LinkPending.tsx) as a direct child, which is
    // what the shared rule a:has(> .link-pending[data-pending]) needs; link-pending-live proves that rule's timing. The
    // mark has no text, so each link's name is unchanged.
    for (const [id, name] of [["tutor-link", "Tutor"], ["calls-link", "Your calls"]] as const) {
      await expect(page.getByTestId(id).locator(":scope > .link-pending"), `${path} ${id}`).toHaveCount(1);
      await expect(page.getByTestId(id), `${path} ${id}`).toHaveAccessibleName(name);
    }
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

/** The stand-in's log of requests for tutor tables and functions since the last reset, as "METHOD path". */
async function tutorRequests(page: Page): Promise<string[]> {
  const r = await page.request.get(`${MOCK}/mock/tutor-requests`);
  return ((await r.json()) as { method: string; path: string }[]).map((x) => `${x.method} ${x.path}`);
}
/** The functions that only read; every other non-GET request is a write. */
const READ_FUNCTIONS = new Set(["/rest/v1/rpc/chat_open_quiz", "/rest/v1/rpc/chat_limits", "/rest/v1/rpc/chat_spend"]);
const writesIn = (log: string[]) => log.filter((l) => !l.startsWith("GET ") && !READ_FUNCTIONS.has(l.split(" ")[1]!));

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
  // quiz_ask stored the conversation's title: the day in words, as the conversation list shows it.
  await page.goto("/tutor");
  await expect(page.locator(`a[href="/tutor?thread=${thread}"] .tutor-list__title`)).toHaveText("Quiz: Tuesday, December 3, 2024");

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
    // Not one request for a tutor table or function, from signing in to the day on screen.
    expect(await tutorRequests(page)).toEqual([]);
  });
}

test("the front door and a day page render when the tutor's tables are missing or slow: no quiz, no error, no wait", async ({ page }) => {
  await signIn(page, "/tutor");
  for (const mode of ["missing", "slow"] as const) {
    await page.request.post(`${MOCK}/mock/tutor-fault?mode=${mode}`);
    for (const path of ["/", "/days/2024-12-03"]) {
      const t0 = Date.now();
      const res = await page.goto(path);
      const took = Date.now() - t0;
      expect(res?.status(), `${mode} ${path}`).toBe(200);
      await expect(page.getByRole("heading", { level: 1 }), `${mode} ${path}`).toBeVisible();
      await expect(page.getByTestId("brief"), `${mode} ${path}`).toBeVisible();
      await expect(page.getByTestId("day-quiz"), `${mode} ${path}`).toHaveCount(0);
      // The ask link needs no read, so it stays.
      await expect(page.getByTestId("day-ask"), `${mode} ${path}`).toBeVisible();
      // The stand-in answers slow reads after 10 seconds; the page stops waiting at the cap (800 ms).
      if (mode === "slow") expect(took, path).toBeLessThan(2500);
    }
  }
});

// Before migration 1700 (the stand-in answers 42P01 for a table, PGRST202 for a function), the tutor's own pages say
// it isn't set up yet: in the site's frame, status 200, nothing to press, no advice to reload, and no read past the
// first that failed. The day page offers no quiz then either: the test above, mode "missing".
for (const p of [
  { path: "/tutor", testid: "tutor", h1: "Tutor", reads: ["GET /rest/v1/chat_threads", "POST /rest/v1/rpc/chat_open_quiz"] },
  { path: "/tutor/memory", testid: "tutor-memory", h1: "What the tutor remembers", reads: ["GET /rest/v1/chat_memories"] },
] as const) {
  test(`${p.path} says the tutor isn't set up yet when its tables are missing, and reads nothing more`, async ({ page }) => {
    await signIn(page, "/tutor");
    await page.request.post(`${MOCK}/mock/tutor-reset`);
    await page.request.post(`${MOCK}/mock/tutor-fault?mode=missing`);
    const fakeBefore = ((await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as unknown[]).length;
    const res = await page.goto(p.path);
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId(p.testid)).toHaveAttribute("data-state", "not_set_up");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(p.h1);
    await expect(page.getByTestId("tutor-unavailable")).toHaveText("The tutor isn’t set up yet.");
    await expect(page.getByText(/reload|couldn’t read/i)).toHaveCount(0);
    // In the site's frame: its banner is there.
    await expect(page.getByRole("banner")).toBeVisible();
    // Nothing to press: no composer, no quiz, no conversation list, no Archive or Retire.
    await expect(page.getByTestId(p.testid).getByRole("button")).toHaveCount(0);
    await expect(page.getByTestId(p.testid).getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Conversations" })).toHaveCount(0);
    expect((await tutorRequests(page)).sort()).toEqual([...p.reads].sort());
    const fakeAfter = ((await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as unknown[]).length;
    expect(fakeAfter).toBe(fakeBefore);
    await expectNoA11yViolations(page);
  });
}

test("with the tutor ready, the owner's day page makes exactly two tutor reads, none on a day without a written brief, and prefetches nothing under /tutor", async ({ page }) => {
  await signIn(page, "/tutor");
  // Any request the browser makes under /tutor from here on: none, since the test never goes there.
  const underTutor: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/tutor")) underTutor.push(`${r.method()} ${u.pathname}${u.search} prefetch=${r.headers()["next-router-prefetch"] ?? "-"}`);
  });
  for (const [path, expected] of [
    ["/days/2024-12-03", ["GET /rest/v1/quiz_items", "POST /rest/v1/rpc/chat_open_quiz"]],
    ["/", ["GET /rest/v1/quiz_items", "POST /rest/v1/rpc/chat_open_quiz"]],
    ["/days/2023-12-19", []],
  ] as const) {
    await page.request.post(`${MOCK}/mock/tutor-reset`);
    await page.goto(path);
    await expect(page.getByTestId("day-ask")).toBeVisible();
    // Links into /tutor in view and hovered: a prefetch would read chat_threads, and shows up here.
    await page.getByTestId("day-ask").scrollIntoViewIfNeeded();
    await page.getByTestId("day-ask").getByRole("link").hover();
    await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Tutor" }).hover();
    await page.waitForTimeout(1500);
    expect((await tutorRequests(page)).sort(), path).toEqual([...expected]);
  }
  expect(underTutor).toEqual([]);
});

test("no GET under /tutor writes: a day page's links, the quiz link, the nav link and every tutor page, loaded and hovered", async ({ page }) => {
  await signIn(page, "/tutor");
  const thread = await seed(page, "quiz");
  const from = (await tutorRequests(page)).length;
  const underTutor: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/tutor")) underTutor.push(r.url());
  });
  await page.goto("/days/2024-10-11");
  const offer = page.getByTestId("day-quiz");
  await expect(offer).toHaveAttribute("data-quiz-offer", "open");
  await offer.getByRole("link", { name: "Go to the quiz" }).hover();
  await page.getByTestId("day-ask").getByRole("link").hover();
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Tutor" }).hover();
  await page.waitForTimeout(1500);
  // Nothing prefetched under /tutor from the day page: not the quiz link, the ask link or the nav link.
  expect(underTutor).toEqual([]);
  for (const path of ["/tutor?day=2024-12-03", `/tutor?thread=${thread}`, "/tutor/memory", "/tutor", "/tutor?day=2024-13-45"]) {
    expect((await page.goto(path))?.status(), path).toBe(200);
    await expect(page.getByTestId("tutor").or(page.getByTestId("tutor-memory")).first()).toBeVisible();
  }
  const log = (await tutorRequests(page)).slice(from);
  expect(log.length).toBeGreaterThan(0);
  expect(writesIn(log)).toEqual([]);
});

test("?day= is untrusted: only a stored day, written or not, becomes the conversation's day; anything else is a plain new conversation", async ({ page }) => {
  await signIn(page, "/tutor");
  const about = page.getByTestId("tutor-about");
  for (const bad of ["2024-13-45", "<script>window.__day=1</script>", "2024-12-04", "2024-12-3", ""]) {
    await page.goto(`/tutor?day=${encodeURIComponent(bad)}`);
    await expect(page.getByTestId("tutor"), bad).toHaveAttribute("data-state", "ready");
    await expect(page.getByLabel("Ask about the markets or a day"), bad).toBeVisible();
    await expect(about, bad).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __day?: number }).__day), bad).toBeUndefined();
  }
  // A stored day with no written brief: the day page offers "Ask about this day" there, so it's accepted.
  await page.goto("/tutor?day=2023-12-19");
  await expect(about).toHaveText("This conversation is about Dec 19, 2023.");
  await page.goto("/tutor?day=2024-12-03");
  await expect(about).toHaveText("This conversation is about Dec 3, 2024.");
});

test("the turn route takes a new conversation's day only if the app stores it; a failed read is a store failure; neither writes or asks", async ({ page }) => {
  await signIn(page, "/tutor");
  const origin = new URL(page.url()).origin;
  const turn = (data: Record<string, unknown>) => page.request.post("/tutor/api/turn", { data, headers: { origin } });
  const fakeCount = async () => ((await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as unknown[]).length;
  const asked = await fakeCount();

  // A well-formed, real date with no brief: refused before any thread, reserve or model request.
  await page.request.post(`${MOCK}/mock/tutor-reset`);
  const unstored = await turn({ text: "What moved?", day: "2024-12-01" });
  expect([unstored.status(), await unstored.json()]).toEqual([400, { ok: false, reason: "bad_day" }]);
  expect(writesIn(await tutorRequests(page))).toEqual([]);

  // The day's read fails: the route's store failure, not "bad day", with the same nothing written.
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=briefs-error`);
  const failed = await turn({ text: "What moved?", day: "2024-12-03" });
  expect([failed.status(), await failed.json()]).toEqual([502, { ok: false, reason: "store_failed" }]);
  expect(writesIn(await tutorRequests(page))).toEqual([]);
  expect(await fakeCount()).toBe(asked);
  await page.request.post(`${MOCK}/mock/tutor-reset`);

  // A stored day with no written brief shown is accepted: the conversation is about it.
  const ok = await turn({ text: "What moved?", day: "2023-12-19" });
  expect(ok.status()).toBe(200);
  expect((await ok.text()).trim().split("\n").map((l) => (JSON.parse(l) as { type: string }).type).at(-1)).toBe("end");
  const sent = (await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as { path: string; body: { messages?: { content: { text?: string }[] }[] } }[];
  const last = sent.filter((r) => r.path === "/v1/messages").at(-1)!;
  expect(last.body.messages![0]!.content[0]!.text).toContain("asked_from_day_page: 2023-12-19");
});

test("answer and grade routes: one stored answer, one grade request of the item's shape, the grade stored, and chat open again", async ({ page }) => {
  await signIn(page, "/tutor");
  const origin = new URL(page.url()).origin;
  const api = (path: string, data: Record<string, unknown>) => page.request.post(path, { data, headers: { origin } });
  const sent = async () => ((await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as { path: string; body: Record<string, unknown> }[]);
  const grades = async () => ((await (await page.request.get(`${MOCK}/mock/tutor-grades`)).json()) as { id: string; item: string; lesson_keepable: boolean; kept: boolean; mechanism: number | null }[]);
  const seedDay = async (q: string) => ((await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz-day&${q}`)).json()) as { thread: string; item: string });

  // A day the app stores a cause for, asked with all five marks.
  const { thread } = await seedDay("day=2023-12-19&reasoning=0");
  const before = (await sent()).length;
  const r = await api("/tutor/api/quiz/answer", { thread, answer: "Yields rose on the hot print, so long bonds fell.", confidence: 70 });
  expect([r.status(), await r.json()]).toEqual([200, { ok: true, graded: true }]);
  const calls = (await sent()).slice(before);
  expect(calls.map((c) => c.path)).toEqual(["/v1/messages/count_tokens", "/v1/messages"]);
  const format = (calls[1]!.body.output_config as { format: { type: string; schema: { properties: Record<string, unknown> } } }).format;
  expect(format.type).toBe("json_schema");
  expect(Object.keys(format.schema.properties)).toContain("mechanism");
  expect((await items(page))[0]).toMatchObject({ state: "graded" });
  expect((await grades())[0]).toMatchObject({ mechanism: 2, lesson_keepable: true });

  // A second answer, or a grade of a graded quiz, asks nothing.
  const again = await api("/tutor/api/quiz/answer", { thread, answer: "Again.", confidence: 10 });
  expect([again.status(), (await again.json()).reason]).toEqual([409, "already_graded"]);
  expect(await (await api("/tutor/api/quiz/grade", { thread })).json()).toEqual({ ok: true, graded: true });
  expect((await sent()).length).toBe(before + 2);

  // The quiz no longer holds chat closed.
  await page.goto("/tutor");
  await expect(composer(page)).toBeVisible();
});

test("an answer the app can't grade against stores nothing; a grade the cap refuses keeps the answer, and Grade it later grades it", async ({ page }) => {
  await signIn(page, "/tutor");
  const origin = new URL(page.url()).origin;
  const api = (path: string, data: Record<string, unknown>) => page.request.post(path, { data, headers: { origin } });
  const fakeCount = async () => ((await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as unknown[]).length;

  // 2024-12-03 has no stored cause: asked with all five marks (as only a record changed since could leave it), the
  // answer is refused and nothing is stored or asked.
  const changed = ((await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz-day&day=2024-12-03&reasoning=0`)).json()) as { thread: string }).thread;
  const asked = await fakeCount();
  const r = await api("/tutor/api/quiz/answer", { thread: changed, answer: "Rates.", confidence: 50 });
  expect([r.status(), await r.json()]).toEqual([409, { ok: false, reason: "record_changed" }]);
  expect((await items(page))[0]).toMatchObject({ state: "open" });
  expect(await fakeCount()).toBe(asked);

  // At the day's cap: the answer is stored, no grade request is made, and the reply says when the cap resets.
  await page.request.post(`${MOCK}/mock/tutor-reset`);
  const { thread } = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz`)).json()) as { thread: string };
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=day-cap`);
  const capped = await api("/tutor/api/quiz/answer", { thread, answer: "Rates fell after the jobs report.", confidence: 40 });
  const body = (await capped.json()) as Record<string, unknown>;
  expect(capped.status()).toBe(200);
  expect(body).toMatchObject({ ok: true, graded: false, reason: "day_cap" });
  expect(String(body.resets_at)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect((await items(page))[0]).toMatchObject({ state: "answered" });

  // Later: the grade route grades the stored answer, reasoning-only as the item was asked.
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=none`);
  const sentBefore = await fakeCount();
  expect(await (await api("/tutor/api/quiz/grade", { thread })).json()).toEqual({ ok: true, graded: true });
  const sent = ((await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as { path: string; body: { messages: { content: string }[]; output_config: { format: { schema: { properties: Record<string, unknown> } } } } }[]).slice(sentBefore);
  const req = sent.find((s) => s.path === "/v1/messages")!;
  expect(req.body.messages[0]!.content).toContain("Rates fell after the jobs report.");
  expect(Object.keys(req.body.output_config.format.schema.properties)).not.toContain("mechanism");
  expect((await items(page))[0]).toMatchObject({ state: "graded" });
});

test("two grades of one answer sent together store one grade; keep stores the lesson once; a lesson with a figure can't be kept", async ({ page }) => {
  await signIn(page, "/tutor");
  const origin = new URL(page.url()).origin;
  const api = (path: string, data: Record<string, unknown>) => page.request.post(path, { data, headers: { origin } });
  const grades = async () => ((await (await page.request.get(`${MOCK}/mock/tutor-grades`)).json()) as { id: string; lesson_keepable: boolean; kept: boolean }[]);
  const messages = async () => ((await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as { path: string }[]).filter((r) => r.path === "/v1/messages").length;

  const { thread } = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz`)).json()) as { thread: string };
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=day-cap`);
  await api("/tutor/api/quiz/answer", { thread, answer: "Rates fell after the jobs report.", confidence: 40 });
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=none`);
  const before = await messages();
  const both = await Promise.all([api("/tutor/api/quiz/grade", { thread }), api("/tutor/api/quiz/grade", { thread })]);
  for (const r of both) expect(await r.json()).toEqual({ ok: true, graded: true });
  expect(await grades()).toHaveLength(1);
  // Reported to the planner: how many grade requests reached the model (2 is accepted; quiz_grade keeps one).
  const reached = (await messages()) - before;
  console.log(`concurrent grade requests reaching the fake API: ${reached}`);
  expect([1, 2]).toContain(reached);

  // Keep it: once, and a repeat is the same success; the memory page lists the lesson.
  const grade = (await grades())[0]!.id;
  expect(await (await api("/tutor/api/quiz/keep", { grade })).json()).toEqual({ ok: true, kept: true });
  expect(await (await api("/tutor/api/quiz/keep", { grade })).json()).toEqual({ ok: true, kept: true });
  await page.goto("/tutor/memory");
  await expect(page.getByRole("region", { name: "Lessons you kept" })).toContainText("Before naming a cause, check it against the release and name what would prove it wrong.");
  await expect(page.getByRole("region", { name: "Lessons you kept" }).getByTestId("tutor-mem")).toHaveCount(1);

  // A lesson with a figure in it is stored as not keepable, and keep refuses it.
  await page.request.post(`${MOCK}/mock/tutor-reset`);
  const other = ((await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz`)).json()) as { thread: string }).thread;
  expect(await (await api("/tutor/api/quiz/answer", { thread: other, answer: "Rates fell. [[fake:lesson_figure]]", confidence: 40 })).json()).toEqual({ ok: true, graded: true });
  const g = (await grades())[0]!;
  expect(g.lesson_keepable).toBe(false);
  const refused = await api("/tutor/api/quiz/keep", { grade: g.id });
  expect([refused.status(), await refused.json()]).toEqual([409, { ok: false, reason: "not_keepable" }]);
  expect(await api("/tutor/api/quiz/keep", { grade: "00000000-0000-4000-8000-000000000000" }).then((x) => x.status())).toBe(404);
});

test("answering in the page: grading is announced, then each mark with its reason, the day's record, and Keep this lesson", async ({ page }) => {
  await signIn(page, "/tutor");
  const { thread } = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz-day&day=2023-12-19&reasoning=0`)).json()) as { thread: string };
  await page.goto(`/tutor?thread=${thread}`);
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
  await page.getByLabel("Your answer", { exact: true }).fill("Yields rose on the hot print, so long bonds fell. [[fake:stall=800]]");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("70");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(page.getByTestId("tutor-quiz-grading")).toHaveText("Grading your answer…");
  await expect(page.getByRole("button", { name: "Send my answer" })).toBeDisabled();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "graded");
  await expect(page.getByTestId("tutor-quiz-grading")).toHaveCount(0);

  const marks = page.getByTestId("tutor-grade-marks");
  await expect(marks.locator("dt")).toHaveText(["How it worked", "Which way", "Evidence", "Other explanations", "Confidence"]);
  await expect(marks.locator(".tutor-grade__score")).toHaveText(["Got it", "Got it", "Partly", "Missed", "Roughly right"]);
  await expect(marks).toContainText("You named the stored cause and how it reached the prices that moved.");
  await expect(marks).toContainText("You said you were 70 out of 100 sure.");
  await expect(page.getByTestId("tutor-grade")).toContainText("What the app recorded for this day:");
  await expect(page.getByTestId("tutor-grade").getByRole("link", { name: "Tuesday, December 19, 2023" })).toHaveAttribute("href", "/days/2023-12-19");
  await expectNoA11yViolations(page);

  // Keep this lesson: once, then it says so, and the memory page lists it.
  const keep = page.getByRole("button", { name: "Keep this lesson" });
  await keep.click();
  await expect(page.getByTestId("tutor-lesson-kept")).toHaveText("Kept. The tutor can recall it.");
  await expect(page.getByTestId("tutor-lesson-kept")).toBeFocused();
  await page.goto("/tutor/memory");
  await expect(page.getByRole("region", { name: "Lessons you kept" })).toContainText("Before naming a cause, check it against the release");

  // Chat is open again.
  await page.goto("/tutor");
  await expect(composer(page)).toBeVisible();
});

test("a grade the cap refuses keeps the answer and says why; Grade it later grades it, and a double click sends once", async ({ page }) => {
  await signIn(page, "/tutor");
  const { thread } = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz`)).json()) as { thread: string };
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=day-cap`);
  await page.goto(`/tutor?thread=${thread}`);
  await page.getByLabel("Your answer", { exact: true }).fill("Rates fell after the jobs report.");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("40");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "answered");
  await expect(page.getByTestId("tutor-quiz-note")).toHaveText("The tutor's daily limit is used up. It resets at midnight New York time.");
  await expect(page.getByTestId("tutor-quiz-answer")).toContainText("Rates fell after the jobs report.");

  await page.request.post(`${MOCK}/mock/tutor-fault?mode=none`);
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/tutor/api/quiz/grade")) posts.push(r.url());
  });
  await page.getByRole("button", { name: "Grade it" }).dblclick();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "graded");
  expect(posts).toHaveLength(1);
  // A reasoning-only day: mechanism and direction say why they weren't graded.
  await expect(page.getByTestId("tutor-grade-marks").locator(".tutor-grade__none")).toHaveText([
    "Not graded for this quiz: the app has no stored cause for this day.",
    "Not graded for this quiz: the app has no stored cause for this day.",
  ]);
  await expect(page.getByTestId("tutor-quiz-note")).toHaveCount(0);
});

test("a reply that isn't a grade, one cut off at max_tokens, or a refusal: settled at its usage, no grade stored, the reason shown and Grade it offered", async ({ page }) => {
  await signIn(page, "/tutor");
  const settles = async () =>
    ((await (await page.request.get(`${MOCK}/mock/tutor-requests`)).json()) as { method: string; path: string }[]).filter((r) => r.path === "/rest/v1/rpc/chat_settle").length;
  const grades = async () => ((await (await page.request.get(`${MOCK}/mock/tutor-grades`)).json()) as unknown[]).length;
  for (const [marker, line] of [
    ["[[fake:bad_grade]]", "The grade didn't come back in a form the app can store. Try again."],
    ["[[fake:max_tokens]]", "The grade didn't come back in a form the app can store. Try again."],
    ["[[fake:stop=refusal]]", "The tutor declined to grade this answer."],
  ] as const) {
    await page.request.post(`${MOCK}/mock/tutor-reset`);
    const { thread } = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz`)).json()) as { thread: string };
    await page.goto(`/tutor?thread=${thread}`);
    await page.getByLabel("Your answer", { exact: true }).fill(`Rates fell after the jobs report. ${marker}`);
    await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("40");
    await page.getByRole("button", { name: "Send my answer" }).click();
    await expect(quiz(page), marker).toHaveAttribute("data-quiz-state", "answered");
    await expect(page.getByTestId("tutor-quiz-note"), marker).toHaveText(line);
    await expect(page.getByRole("button", { name: "Grade it" }), marker).toBeVisible();
    expect(await settles(), marker).toBe(1);
    expect(await grades(), marker).toBe(0);
  }
});

test("a view retired while its quiz is open is graded on the words stored when it was asked, and shows as retired, with no button (s2, f)", async ({ page }) => {
  await signIn(page, "/tutor");
  await page.request.post(`${MOCK}/mock/tutor-seed?name=view`);
  await page.goto("/tutor");
  await page.getByRole("button", { name: "Quiz me" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
  const quizUrl = page.url();

  // Retire the view on the memory page while its quiz is open.
  await page.goto("/tutor/memory");
  await page.getByRole("button", { name: /^Retire/ }).click();
  await page.getByRole("button", { name: "Retire it" }).click();
  await expect(page.getByTestId("tutor-memory-empty")).toBeVisible();

  await page.goto(quizUrl);
  await page.getByLabel("Your answer", { exact: true }).fill("It still holds: the first cut is priced and long bonds rallied.");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("55");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "graded");
  const sent = (await (await page.request.get("http://127.0.0.1:3133/__requests")).json()) as { path: string; body: { messages: { content: string }[] } }[];
  const grade = sent.filter((r) => r.path === "/v1/messages").at(-1)!;
  expect(grade.body.messages[0]!.content).toContain("<saved_view>");
  expect(grade.body.messages[0]!.content).toContain("Long Treasuries rally into the first cut");
  await expect(page.getByTestId("tutor-grade-marks").locator(".tutor-grade__none").first()).toHaveText("Not graded for this quiz: the app holds no verdict on your view.");
  await expect(page.getByTestId("tutor-grade")).not.toContainText("What the app recorded");

  // The page reads the memory's status: retired, so it says so, with nothing to press, then and after a reload.
  for (const pass of ["first load", "reload"]) {
    await expect(page.getByTestId("tutor-view-choice"), pass).toHaveText("Retired. The tutor won't use this view again.");
    await expect(page.getByRole("button", { name: "Retire this view" }), pass).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Keep it" }), pass).toHaveCount(0);
    if (pass === "first load") await page.reload();
  }
});

test("a graded view that stays kept says so with nothing to press; Retire this view asks first, and retired shows after a reload (e, f)", async ({ page }) => {
  await signIn(page, "/tutor");
  await page.request.post(`${MOCK}/mock/tutor-seed?name=view`);
  await page.goto("/tutor");
  await page.getByRole("button", { name: "Quiz me" }).click();
  await page.getByLabel("Your answer", { exact: true }).fill("It still holds: the first cut is priced and long bonds rallied.");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("55");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "graded");

  const kept = "You keep this view unless you retire it. The tutor will ask you about it again in about a month.";
  await expect(page.getByTestId("tutor-view-choice")).toContainText(kept);
  // No Keep it: keeping is what happens without a press, so a button for it would write nothing.
  await expect(page.getByRole("button", { name: "Keep it" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("tutor-view-choice")).toContainText(kept);

  // Retire this view asks first; the question takes focus, as on the memory page. Keep it there only closes the
  // question, and focus goes back to the button that opened it.
  const retire = page.getByRole("button", { name: "Retire this view" });
  await retire.click();
  const ask = page.getByRole("group", { name: "Retiring can’t be undone. The tutor won’t use this again." });
  await expect(ask).toBeFocused();
  await ask.getByRole("button", { name: "Keep it" }).click();
  await expect(retire).toBeFocused();
  await expect(page.getByTestId("tutor-view-choice")).toContainText(kept);
  await expectNoA11yViolations(page);

  await retire.click();
  await page.getByRole("button", { name: "Retire it" }).click();
  const line = page.getByTestId("tutor-view-choice");
  await expect(line).toHaveText("Retired. The tutor won't use this view again.");
  await expect(line).toBeFocused();
  await page.reload();
  await expect(page.getByTestId("tutor-view-choice")).toHaveText("Retired. The tutor won't use this view again.");
  await expect(page.getByRole("button", { name: "Retire this view" })).toHaveCount(0);
});

test("a graded view whose memory was deleted by hand still loads in full: the grade, the gone line, no Retire (planner 20:38Z)", async ({ page }) => {
  await signIn(page, "/tutor");
  await page.request.post(`${MOCK}/mock/tutor-seed?name=view`);
  await page.goto("/tutor");
  await page.getByRole("button", { name: "Quiz me" }).click();
  await page.getByLabel("Your answer", { exact: true }).fill("It still holds: the first cut is priced and long bonds rallied.");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("55");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "graded");

  // The view's row is deleted by hand; the quiz item still names it.
  await page.request.post(`${MOCK}/mock/tutor-forget?kind=view`);
  await page.reload();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "graded");
  await expect(page.getByTestId("tutor-grade")).toBeVisible();
  await expect(page.getByTestId("tutor-grade-marks").locator(".tutor-grade__none").first()).toHaveText("Not graded for this quiz: the app holds no verdict on your view.");
  await expect(page.getByTestId("tutor-view-choice")).toHaveText("This view is no longer in your memory.");
  await expect(page.getByRole("button", { name: "Retire this view" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Keep it" })).toHaveCount(0);
  await expect(page.getByTestId("tutor")).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("tutor-unavailable")).toHaveCount(0);
  await expectNoA11yViolations(page);

  // The memory page doesn't fail on an item naming a deleted memory, and Quiz me still answers (here, nothing due).
  await page.goto("/tutor/memory");
  await expect(page.getByTestId("tutor-memory")).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("tutor-unavailable")).toHaveCount(0);
  await page.goto("/tutor");
  await page.getByRole("button", { name: "Quiz me" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
});

test("an answered quiz holds Archive back with a reason; once its record changes it can't be graded, and nothing is offered (a, c)", async ({ page }) => {
  await signIn(page, "/tutor");
  const { thread } = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz-day&reasoning=0`)).json()) as { thread: string };
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=day-cap`);
  await page.goto(`/tutor?thread=${thread}`);
  await page.getByLabel("Your answer", { exact: true }).fill("Rates fell after the jobs report.");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("40");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "answered");
  // Answered, not graded: no Archive, and the line says why.
  await expect(page.getByTestId("tutor-archive-held")).toHaveText("Grade this quiz before archiving the conversation.");
  await expect(page.getByTestId("tutor-archive")).toHaveCount(0);

  // The day's record loses its cause: Grade it is refused, and the page shows it can't be graded, with no Grade it,
  // no Skip, no Archive and no archive line, then and after a reload.
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=none`);
  await page.request.post(`${MOCK}/mock/tutor-unwrite?day=2023-12-19`);
  await page.getByRole("button", { name: "Grade it" }).click();
  const line =
    "The app's record for this day changed after you answered, so this answer can't be graded. Your answer is kept, and this conversation stays in your list.";
  for (const pass of ["after Grade it", "reload"]) {
    await expect(page.getByTestId("tutor-quiz-not-gradable"), pass).toHaveText(line);
    await expect(page.getByRole("button", { name: "Grade it" }), pass).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Skip this quiz" }), pass).toHaveCount(0);
    await expect(page.getByTestId("tutor-archive"), pass).toHaveCount(0);
    await expect(page.getByTestId("tutor-archive-held"), pass).toHaveCount(0);
    await expect(page.getByTestId("tutor-quiz-answer"), pass).toContainText("Rates fell after the jobs report.");
    if (pass === "after Grade it") await page.reload();
  }
  await expectNoA11yViolations(page);
});

test("an answered, ungraded quiz in one conversation blocks nothing: a chat turn in another and a new quiz both work (d)", async ({ page }) => {
  await signIn(page, "/tutor");
  const { thread } = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz`)).json()) as { thread: string };
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=day-cap`);
  await page.goto(`/tutor?thread=${thread}`);
  await page.getByLabel("Your answer", { exact: true }).fill("Rates fell after the jobs report.");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("40");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "answered");
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=none`);

  // chat_open_quiz reports no open quiz for an answered item, so chat is open in a new conversation.
  await page.goto("/tutor");
  await expect(page.getByTestId("tutor-quiz-lock")).toHaveCount(0);
  await composer(page).fill("What moved markets on the latest day?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(status(page)).toHaveText("Answer ready");
  await expect(page.getByRole("article", { name: "Tutor" }).last()).not.toBeEmpty();

  // And a new quiz can be started.
  await page.request.post(`${MOCK}/mock/tutor-seed?name=view`);
  await page.goto("/tutor");
  await page.getByRole("button", { name: "Quiz me" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
  expect(new URL(page.url()).searchParams.get("thread")).not.toBe(thread);
});

test("a grade the per-request ceiling refuses for a stored answer says it's too long and offers no Grade it (b)", async ({ page }) => {
  await signIn(page, "/tutor");
  const { thread } = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz`)).json()) as { thread: string };
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=day-cap`);
  await page.goto(`/tutor?thread=${thread}`);
  await page.getByLabel("Your answer", { exact: true }).fill("Rates fell after the jobs report.");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("40");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "answered");
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=call-max-low`);
  await page.getByRole("button", { name: "Grade it" }).click();
  await expect(page.getByTestId("tutor-quiz-note")).toHaveText("This answer is too long to grade.");
  await expect(page.getByRole("button", { name: "Grade it" })).toHaveCount(0);
  await page.request.post(`${MOCK}/mock/tutor-fault?mode=none`);
});

test("an open quiz the answer route can't grade against keeps the words and Skip; a view's line names no day", async ({ page }) => {
  await signIn(page, "/tutor");
  const { thread } = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=quiz-day&day=2024-12-03&reasoning=0`)).json()) as { thread: string };
  await page.goto(`/tutor?thread=${thread}`);
  await page.getByLabel("Your answer", { exact: true }).fill("Rates.");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("50");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(page.getByTestId("tutor-quiz-note")).toHaveText("The app's record for this day changed, so this answer can't be graded.");
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "open");
  await expect(page.getByLabel("Your answer", { exact: true })).toHaveValue("Rates.");
  await expect(page.getByRole("button", { name: "Skip this quiz" })).toBeEnabled();

  // A view whose stored facts aren't a view's: the same refusal, worded without a day.
  await page.request.post(`${MOCK}/mock/tutor-reset`);
  const v = (await (await page.request.post(`${MOCK}/mock/tutor-seed?name=view-bad-facts`)).json()) as { thread: string };
  await page.goto(`/tutor?thread=${v.thread}`);
  await page.getByLabel("Your answer", { exact: true }).fill("Still holds.");
  await page.getByLabel("How sure are you of your answer, 0 to 100?").fill("50");
  await page.getByRole("button", { name: "Send my answer" }).click();
  await expect(page.getByTestId("tutor-quiz-note")).toHaveText("This quiz can't be graded against what the app has stored. Skip it to carry on.");
  await page.getByRole("button", { name: "Skip this quiz" }).click();
  await expect(quiz(page)).toHaveAttribute("data-quiz-state", "skipped");
});

