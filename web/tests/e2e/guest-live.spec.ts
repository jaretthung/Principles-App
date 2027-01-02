import { expect, test, type Page } from "@playwright/test";
import { accountLine } from "./account";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";

// Guest sign-in, against `next start` in live mode with GUEST_EMAIL set (port 3118, playwright.config.ts) and
// tests/e2e/mock-supabase.mjs, whose shared guest account signs in with one password and reads as an invited reader.
// Port 3101 is the same app with no guest account: there the block is absent. Runs in the live projects: at a phone's
// width (390, set here, in place of the desktop's) and at 320.
test.use({ baseURL: "http://localhost:3118" });
test.beforeEach(async ({ page }) => {
  if ((page.viewportSize()?.width ?? 0) > 390) await page.setViewportSize({ width: 390, height: 844 });
});
const GUEST_EMAIL = "guest@example.com";
// The stand-in's password, spaces and all: the form sends it as typed.
const PASSWORD = "  correct horse battery  ";
const DAY = "/days/2024-10-11";
const CARD = `${DAY}?card=size-acn`;
const NO_GUEST = "http://localhost:3101";

/**
 * Axe checks the page has a title. After a client-side navigation (a guest's sign-in lands that way) Next commits the
 * new title a moment after the page's content, with no title in between, so each such test waits for its page's title
 * before calling this.
 */
async function expectNoA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

async function enterAsGuest(page: Page, password = PASSWORD) {
  const block = page.getByTestId("guest-sign-in");
  await block.getByLabel("Guest password").fill(password);
  await block.getByRole("button", { name: "Enter as guest" }).click();
}

/**
 * A try that is meant to be refused: sends it, then waits until the answer is drawn (the button stops saying
 * "Checking…" in that same render). A refused try redraws the field empty, so the next password is typed after.
 */
async function refusedTry(page: Page, password: string) {
  const block = page.getByTestId("guest-sign-in");
  await block.getByLabel("Guest password").fill(password);
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/sign-in"),
    block.getByRole("button", { name: "Enter as guest" }).click(),
  ]);
  await expect(block.getByRole("button", { name: "Enter as guest" })).not.toHaveAttribute("aria-disabled", "true");
}

/** The guest's address appears nowhere a reader or a screen reader can find it. */
async function expectNoGuestAddress(page: Page) {
  expect(await page.content()).not.toContain(GUEST_EMAIL);
}

test("the sign-in page offers guest access below the other ways in, and says what a guest can do", async ({ page }) => {
  await page.goto("/sign-in");
  const block = page.getByTestId("guest-sign-in");
  await expect(block.getByRole("heading", { level: 2, name: "Guest access" })).toBeVisible();
  const field = block.getByLabel("Guest password");
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toHaveAttribute("autocomplete", "current-password");
  await expect(field).toHaveAccessibleDescription("Guests can read every day and card. Recording calls is for the app’s owner.");
  // A guest password is on the page, so the lede no longer says there is none.
  await expect(page.getByText("There’s no password")).toHaveCount(0);
  // The email form comes first, and Enter there still asks for a code: the guest block is its own form.
  const email = page.getByLabel("Email address");
  const box = async (l: ReturnType<Page["getByLabel"]>) => (await l.boundingBox())!.y;
  expect(await box(email)).toBeLessThan(await box(field));
  await expectNoGuestAddress(page);
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);
});

test("a guest signs in, lands on the days, and the header says Guest, never the address", async ({ page }) => {
  await page.goto("/sign-in");
  await enterAsGuest(page);
  await expect(page).toHaveURL(/\/days$/);
  await expect(accountLine(page).getByTestId("guest-badge")).toBeVisible();
  await expect(accountLine(page).getByTestId("guest-badge")).toHaveText("Guest");
  await expect(page.getByTestId("reader-badge")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Your calls" })).toHaveCount(0);
  await expect(page).toHaveTitle("Trading days | Market Close Analyst");
  // The header holds the name, Search and, on a wide screen, the account: never past the screen. On a phone the account
  // line is at the page's foot.
  await expect(page.getByTestId("search-link")).toBeVisible();
  const header = await page.locator(".site-header__inner").evaluate((h) => ({ sw: h.scrollWidth, cw: h.clientWidth }));
  expect(header.sw).toBeLessThanOrEqual(header.cw);
  await expectNoGuestAddress(page);
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);
});

test("a guest reads the morning briefing: Morning leads the tab bar, no Your calls anywhere, the header fits", async ({ page }) => {
  await page.goto("/sign-in");
  await enterAsGuest(page);
  await expect(page).toHaveURL(/\/days$/);
  const nav = page.getByRole("navigation", { name: "Pages" });
  await expect(nav.getByRole("link")).toHaveText(["Morning", "Latest day", "Days", "Principles", "Industries"]);
  await expect(page.getByRole("link", { name: "Your calls" })).toHaveCount(0);
  await nav.getByRole("link", { name: "Morning" }).click();
  await expect(page).toHaveURL(/\/morning$/);
  await expect(page.getByTestId("morning")).toHaveAttribute("data-date", "2024-12-04");
  await expect(nav.locator("[aria-current=page]")).toHaveText("Morning");
  await expect(page).toHaveTitle("Morning briefing, Wednesday, December 4, 2024 | Market Close Analyst");
  const header = await page.locator(".site-header__inner").evaluate((h) => ({ sw: h.scrollWidth, cw: h.clientWidth }));
  expect(header.sw).toBeLessThanOrEqual(header.cw);
  await expectNoGuestAddress(page);
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);
});

test("a guest's card shows no call form, only the read-only line: by direct load, and by a click from the day", async ({ page }) => {
  await page.goto(CARD);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await enterAsGuest(page);
  // Back where they were going.
  await expect(page).toHaveURL(/\/days\/2024-10-11\?card=size-acn$/);

  const readOnly = async () => {
    const call = page.getByTestId("your-call");
    await expect(call.getByTestId("call-reader")).toHaveText("Making calls is for the app’s owner, so the form is switched off.");
    await expect(call.locator("fieldset.call__fields")).toHaveAttribute("disabled", "");
    await expect(call.getByRole("button", { name: "Record my call", includeHidden: true })).toHaveCount(0);
    await expect(accountLine(page).getByTestId("guest-badge")).toBeVisible();
    await expectNoGuestAddress(page);
  };
  await readOnly();
  await expect(page).toHaveTitle(/^Friday, October 11, 2024, .+ \| Market Close Analyst$/);
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);

  // Client navigation: from the days list to the day, then the card's tile.
  await page.goto("/days");
  await page.locator(`a[href="${DAY}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`${DAY}$`));
  await page.locator("#card-size-acn a.tile__link").click();
  await expect(page).toHaveURL(/\?card=size-acn$/);
  await readOnly();
});

test("a guest's calls page is the reader view, with nothing listed", async ({ page }) => {
  await page.goto("/sign-in?next=%2Fcalls");
  await enterAsGuest(page);
  await expect(page).toHaveURL(/\/calls$/);
  await expect(page.getByTestId("calls-reader")).toHaveText("Making calls is for the app’s owner, so there are none to list here.");
  await expect(page.getByTestId("call-row")).toHaveCount(0);
  await expect(page).toHaveTitle("Your calls | Market Close Analyst");
  await expectNoGuestAddress(page);
  await expectNoA11yViolations(page);
});

test("a wrong password says so, keeps focus on the field and marks it; a busy service does not mark it", async ({ page }) => {
  await page.goto("/sign-in");
  await refusedTry(page, "wrong password");
  const field = page.getByLabel("Guest password");
  const error = page.getByTestId("guest-error");
  await expect(error).toHaveText("That guest password is wrong. Check it with the person who gave it to you.");
  await expect(error).toHaveAttribute("role", "alert");
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAttribute("aria-describedby", "guest-error guest-hint");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expectNoA11yViolations(page);

  // The password as typed: the same words without their spaces are wrong.
  await refusedTry(page, PASSWORD.trim());
  await expect(error).toHaveText(/guest password is wrong/);

  await refusedTry(page, "slow down");
  await expect(error).toHaveText("Too many requests from this connection. Wait a few minutes, then try again.");
  await expect(field).not.toHaveAttribute("aria-invalid", "true");

  await refusedTry(page, "");
  await expect(error).toHaveText("Enter the guest password.");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toBeFocused();
});

test("next is honoured, and an unsafe next falls back to the days", async ({ page }) => {
  await page.goto(`/sign-in?next=${encodeURIComponent(CARD)}`);
  await enterAsGuest(page);
  await expect(page).toHaveURL(/\/days\/2024-10-11\?card=size-acn$/);

  await page.context().clearCookies();
  await page.goto(`/sign-in?next=${encodeURIComponent("//evil.example/days")}`);
  await enterAsGuest(page);
  await expect(page).toHaveURL(/localhost:3118\/days$/);
});

test("a guest signs out of this browser only", async ({ page, browser }) => {
  await page.goto("/sign-in");
  await enterAsGuest(page);
  await expect(page).toHaveURL(/\/days$/);
  const other = await browser.newContext({ baseURL: "http://localhost:3118" });
  const second = await other.newPage();
  await second.goto("/sign-in");
  await enterAsGuest(second);
  await expect(second).toHaveURL(/\/days$/);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in\?signed_out=1$/);
  // The other guest is still in.
  await second.reload();
  await expect(accountLine(second).getByTestId("guest-badge")).toBeVisible();
  await other.close();
});

test("with no guest account set up, there is no guest block", async ({ page }) => {
  await page.goto(`${NO_GUEST}/sign-in`);
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.getByTestId("guest-sign-in")).toHaveCount(0);
  await expect(page.getByLabel("Guest password")).toHaveCount(0);
  await expect(page.getByText("There’s no password.")).toHaveCount(1);
});
