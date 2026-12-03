import { expect, test, type Page } from "@playwright/test";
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
  const account = page.getByTestId("account");
  await expect(account).toContainText("reader@example.com");
  await expect(page.getByTestId("reader-badge")).toHaveText("Invited reader");
  await expect(page.getByRole("link", { name: "Your calls" })).toHaveCount(0);

  const call = page.getByTestId("your-call");
  await expect(call.getByTestId("call-reader")).toHaveText(
    "You’re signed in as an invited reader. Making calls is for the app’s owner, so the form is switched off.",
  );
  await expect(call.locator("fieldset.call__fields")).toHaveAttribute("disabled", "");
  await expect(call.getByLabel("Reason, in a line")).toBeDisabled();
  await expect(call.getByRole("button", { name: "Record my call" })).toHaveCount(0);
  // Practice mode works for a reader too: no call to record, so they decide, then show the explanation.
  await expect(page.locator("html")).toHaveAttribute("data-hide-why", "");
  await expect(page.getByTestId("detail-panel").getByTestId("why-bar")).toHaveAttribute("data-bar", "decide");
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
  // In the nav (on a phone the open card covers the tab bar, so present rather than on screen).
  await expect(page.getByRole("link", { name: "Your calls", includeHidden: true })).toHaveCount(1);
  await expect(page.getByTestId("reader-badge")).toHaveCount(0);
  const call = page.getByTestId("your-call");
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
