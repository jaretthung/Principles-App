import { expect, test, type Page } from "@playwright/test";
import { accountLine } from "./account";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// Google sign-in and invited readers, against `next start` in live mode and
// tests/e2e/mock-supabase.mjs, whose /auth/v1/authorize stands in for
// Google's account chooser (owner, invited reader, not invited, a failing
// access check, and Cancel). SITE_URL is http://localhost:3101, the one return
// address the mock allows.
const CARD = "/days/2024-10-11?card=size-acn";

async function expectNoA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** From the sign-in page: "Continue with Google", then pick an account in the stand-in chooser. */
async function google(page: Page, account: string) {
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("heading", { name: "Choose an account" })).toBeVisible();
  await page.getByRole("link", { name: account }).click();
}

test("the sign-in page offers Google first, and Enter in the email field still asks for a code", async ({ page }) => {
  await page.goto("/sign-in");
  const button = page.getByRole("button", { name: "Continue with Google" });
  await expect(button).toBeVisible();
  await expect(page.getByText("Use the Google account your invite was sent to")).toBeVisible();
  // Google comes before the email field in reading order.
  const order = await page.evaluate(() => {
    const g = document.querySelector('[data-testid="google-sign-in"]')!;
    const e = document.querySelector("#email")!;
    return g.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING;
  });
  expect(order).toBeTruthy();
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);

  await page.getByLabel("Email address").fill("owner@example.com");
  await page.getByLabel("Email address").press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Enter your code" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toHaveCount(0);
});

test("Google asks which account, and returns to the callback with a PKCE challenge", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("heading", { name: "Choose an account" })).toBeVisible();
  const authorize = new URL(page.url());
  expect(authorize.searchParams.get("redirect_to")).toBe("http://localhost:3101/auth/callback");
  expect(authorize.searchParams.get("code_challenge_method")).toBe("s256");
  expect(authorize.searchParams.get("prompt")).toBe("select_account");
});

test("an invited reader reads the day, with calls switched off and said so", async ({ page }) => {
  await page.goto(CARD);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await google(page, "reader@example.com");

  // Back where they were going.
  await expect(page).toHaveURL(/\/days\/2024-10-11\?card=size-acn$/);
  const account = accountLine(page);
  await expect(account).toContainText("reader@example.com");
  await expect(account.getByTestId("reader-badge")).toHaveText("Invited reader");
  await expect(page.getByRole("link", { name: "Your calls" })).toHaveCount(0);

  const call = page.getByTestId("your-call");
  await expect(call.getByTestId("call-reader")).toHaveText(
    "Making calls is for the app’s owner, so the form is switched off.",
  );
  await expect(call.locator("fieldset.call__fields")).toHaveAttribute("disabled", "");
  await expect(call.getByLabel("Reason, in a line")).toBeDisabled();
  await expect(call.getByRole("button", { name: "Record my call", includeHidden: true })).toHaveCount(0);
  // Practice mode works for a reader too: they name the cause, then show the explanation.
  await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
  await expect(page.getByTestId("detail-panel").getByTestId("why-bar")).toHaveAttribute("data-bar", "ask");
  await expect(page.getByTestId("practice-on")).toHaveText("Practice mode is on: causes stay hidden until you choose to show them.", { useInnerText: true });
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);

  await page.goto("/calls");
  await expect(page.getByTestId("calls-reader")).toContainText("Making calls is for the app’s owner");
  await expect(page.getByTestId("call-row")).toHaveCount(0);
});

test("an account that isn't invited sees no data, says which account it is, and can sign out", async ({ page }) => {
  await page.goto("/days/2024-07-16");
  await google(page, "stranger@example.com");

  await expect(page).toHaveURL(/\/not-invited$/);
  await expect(page.getByRole("heading", { level: 1, name: "This account isn’t invited" })).toBeVisible();
  await expect(page).toHaveTitle("Not invited | Market Close Analyst");
  await expect(page.getByTestId("not-invited")).toContainText("You’re signed in as stranger@example.com.");
  await expect(page.getByRole("link", { name: "Your calls" })).toHaveCount(0);
  await expect(page.getByTestId("reader-badge")).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);

  // Every page with data sends it back here.
  for (const path of ["/days", CARD, "/calls"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/not-invited$/);
  }

  await page.getByRole("button", { name: "Sign out and use another account" }).click();
  await expect(page).toHaveURL(/\/sign-in\?signed_out=1$/);
  await page.goto("/days");
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("when access can't be checked, it says so rather than calling the account uninvited", async ({ page }) => {
  await page.goto("/sign-in");
  await google(page, "flaky@example.com");
  await expect(page).toHaveURL(/\/not-invited$/);
  await expect(page.getByRole("heading", { level: 1, name: "Access couldn’t be checked" })).toBeVisible();
  await expect(page).toHaveTitle("Access not checked | Market Close Analyst");
  await expectNoA11yViolations(page);
  await page.getByRole("link", { name: "Try again" }).click();
  await expect(page).toHaveURL(/\/not-invited$/);
});

test("the owner can sign in with Google too, and keeps calls", async ({ page }) => {
  await page.goto(CARD);
  await google(page, "owner@example.com");
  await expect(page).toHaveURL(/\/days\/2024-10-11\?card=size-acn$/);
  // Linked for the owner: in the bar on a wide screen, in the header on a phone; both are in the page, one shown at a
  // width (on a phone the open card covers the page, so present rather than on screen).
  await expect(page.getByRole("link", { name: "Your calls", includeHidden: true })).toHaveCount(2);
  await expect(page.locator('a[href="/calls"]')).toHaveCount(2);
  await expect(page.getByTestId("reader-badge")).toHaveCount(0);
  const call = page.getByTestId("your-call");
  await call.getByText("Make a call from now").click();
  await expect(call.getByRole("button", { name: "Record my call" })).toBeVisible();
  await expect(call.getByTestId("call-reader")).toHaveCount(0);
  // Signed in, /not-invited has nothing to say.
  await page.goto("/not-invited");
  await expect(page).toHaveURL(/\/days$/);
});

test("a cancel at Google comes back to sign-in with a fixed line, nothing from the address", async ({ page }) => {
  await page.goto("/sign-in");
  await google(page, "Cancel");
  await expect(page).toHaveURL(/\/sign-in\?google=failed$/);
  await expect(page.getByTestId("google-failed")).toHaveText(
    "Google sign-in didn’t finish. Try again, or use a code by email if your account has one.",
  );
  await expect(page.getByText("The user cancelled")).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test("a code is useless in another browser, which has no verifier", async ({ page, browser }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  // Stop the chooser's redirect at the callback, and replay that address elsewhere.
  const href = await page.getByRole("link", { name: "reader@example.com" }).getAttribute("href");
  const chooser = new URL(href!, page.url());
  const res = await page.request.get(chooser.toString(), { maxRedirects: 0 });
  const callback = res.headers()["location"]!;
  expect(callback).toMatch(/^http:\/\/localhost:3101\/auth\/callback\?code=/);

  const other = await browser.newContext({ baseURL: "http://localhost:3101" });
  const stranger = await other.newPage();
  await stranger.goto(callback);
  await expect(stranger).toHaveURL(/\/sign-in\?google=failed$/);
  await stranger.goto("/days");
  await expect(stranger).toHaveURL(/\/sign-in$/);
  await other.close();
});

test("/not-invited, signed out, is the sign-in page", async ({ page }) => {
  await page.goto("/not-invited");
  await expect(page).toHaveURL(/\/sign-in$/);
});

// Ruling C: Morning leads the pages; Your calls is the owner's, in the bar on a wide screen and in the header on a
// phone. The tutor, also the owner's, goes the same way, after it. At 390 and 320 (and at this project's width), for
// the owner and an invited reader.
for (const [who, account] of [["the owner", "owner@example.com"], ["an invited reader", "reader@example.com"]] as const) {
  test(`${who}: Morning first at 390, 320 and this width; Your calls only for the owner, never twice; the header fits`, async ({ page }) => {
    await page.goto("/morning");
    await expect(page).toHaveURL(/\/sign-in\?next=/);
    await google(page, account);
    await expect(page).toHaveURL(/\/morning$/);
    await expect(page.getByTestId("morning")).toHaveAttribute("data-date", "2024-12-04");
    const nav = page.getByRole("navigation", { name: "Pages" });
    for (const width of [390, 320, page.viewportSize()!.width]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/morning");
      const phone = width <= 640;
      const pages = ["Morning", "Latest day", "Days", "Principles", "Industries"];
      const owner = account === "owner@example.com";
      // Terms, Your calls and Tutor are wide-only: on a phone the tab bar holds the five pages.
      await expect(nav.getByRole("link"), `${width}`).toHaveText(phone ? pages : owner ? [...pages, "Terms", "Your calls", "Tutor"] : [...pages, "Terms"]);
      await expect(nav.locator("[aria-current=page]"), `${width}`).toHaveText("Morning");
      await expect(page.getByRole("link", { name: "Your calls", exact: true }), `${width}`).toHaveCount(owner ? 1 : 0);
      await expect(page.getByRole("link", { name: "Tutor", exact: true }), `${width}`).toHaveCount(owner ? 1 : 0);
      // The practice line promises a call only to the owner, who can record one.
      await expect(page.getByTestId("morning-calls-first"), `${width}`).toHaveText(owner ? "Make your calls first" : "Try the cards first");
      if (owner && phone) await expect(page.getByTestId("calls-link"), `${width}`).toBeVisible();
      if (owner && phone) await expect(page.getByTestId("tutor-link"), `${width}`).toBeVisible();
      const header = await page.locator(".site-header__inner").evaluate((h) => h.scrollWidth <= h.clientWidth);
      expect(header, `${width}`).toBe(true);
      await expectNoSidewaysScroll(page);
    }
    await expectNoA11yViolations(page);
    if (account === "owner@example.com") {
      await page.getByRole("link", { name: "Your calls", exact: true }).click();
      await expect(page).toHaveURL(/\/calls$/);
      await expect(page.getByRole("link", { name: "Your calls", exact: true })).toHaveAttribute("aria-current", "page");
    }
  });
}

// d2 (reviewer 12-09): this server has a site address but no model key, so the tutor is "off". The owner's day pages
// must make no request at all for a tutor table or function: counted at the stand-in, not read from the code.
test("with the tutor off, the owner's front door and day pages make no tutor request and offer nothing from it", async ({ page }) => {
  const MOCK = "http://127.0.0.1:3131";
  await page.request.post(`${MOCK}/mock/tutor-reset`);
  await page.goto("/days/2024-12-03");
  await google(page, "owner@example.com");
  for (const path of ["/", "/days/2024-12-03", "/days/2024-10-11", "/days/2023-12-19"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }), path).toBeVisible();
    await expect(page.getByTestId("day-quiz"), path).toHaveCount(0);
    await expect(page.getByTestId("day-ask"), path).toHaveCount(0);
  }
  await page.waitForTimeout(1000);
  expect(await (await page.request.get(`${MOCK}/mock/tutor-requests`)).json()).toEqual([]);
});

// With no model key (this server), the owner's tutor page says what to do, and offers nothing that could call the
// model; anyone else sees neither off line. The lines are those of lib/tutor/state.ts (TUTOR_OFF_LINES).
const NO_KEY_LINE = "The tutor isn’t set up yet. This site has no API key for it. Add ANTHROPIC_API_KEY in the hosting settings (Production only), then redeploy.";
const SWITCHED_OFF_LINE = "The tutor is switched off on this site.";
test("with no model key, the owner's tutor page says how to set it up and offers nothing; no one else sees that line", async ({ page, browser }) => {
  const MOCK = "http://127.0.0.1:3131";
  await page.request.post(`${MOCK}/mock/tutor-reset`);
  await page.goto("/tutor");
  await google(page, "owner@example.com");
  for (const path of ["/tutor", "/tutor/memory"]) {
    await page.goto(path);
    // The page's own element (the tutor or its memory page), not the nav's tutor link.
    const main = page.locator("[data-testid=tutor], [data-testid=tutor-memory]");
    await expect(main, path).toHaveAttribute("data-state", "off");
    await expect(main, path).toHaveAttribute("data-off", "no_key");
    await expect(page.getByTestId("tutor-unavailable"), path).toHaveText(NO_KEY_LINE);
    await expect(main.locator("form, textarea, input, button"), path).toHaveCount(0);
  }
  // The owner can still find the line from the nav.
  await expect(page.getByRole("link", { name: "Tutor", exact: true })).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(await (await page.request.get(`${MOCK}/mock/tutor-requests`)).json()).toEqual([]);

  // An invited reader, signed in: the tutor is the owner's, as before; neither off line. Each page is closed even if a
  // check fails.
  const baseURL = test.info().project.use.baseURL;
  const reader = await browser.newPage({ baseURL });
  try {
    await reader.goto("/tutor");
    await google(reader, "reader@example.com");
    await reader.goto("/tutor");
    await expect(reader.getByTestId("tutor-unavailable")).toHaveText("The tutor is only for the account owner.");
    // Signed out: the sign-in page; neither off line anywhere.
    const visitor = await browser.newPage({ baseURL });
    try {
      await visitor.goto("/tutor");
      await expect(visitor.getByRole("button", { name: "Continue with Google" })).toBeVisible();
      for (const p of [reader, visitor]) {
        const text = await p.locator("body").innerText();
        expect(text).not.toContain(NO_KEY_LINE);
        expect(text).not.toContain(SWITCHED_OFF_LINE);
        expect(text).not.toContain("ANTHROPIC_API_KEY");
      }
    } finally {
      await visitor.close();
    }
  } finally {
    await reader.close();
  }
});
