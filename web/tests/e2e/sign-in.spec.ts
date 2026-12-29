import { expect, test, type Page } from "@playwright/test";
import { accountLine } from "./account";
import AxeBuilder from "@axe-core/playwright";
import { A11Y_TAGS } from "./a11y";
import { practiceOff } from "./practice";
import fixtures from "../../fixtures/briefs.json" with { type: "json" };
import written from "../../fixtures/rendered-briefs.json" with { type: "json" };

// Runs against `next start` in live mode, talking to tests/e2e/mock-supabase.mjs.
const OWNER = "owner@example.com";
const LONG_ADDRESS = "a.rather.long.name.for.an.address.in.a.header@example.com";
const CODE = "246810";
// The stand-in's one live day with no written brief yet (tests/e2e/mock-supabase.mjs).
const NOT_WRITTEN_YET = "2023-12-19";
const text = (segs: { text: string }[]) => segs.map((x) => x.text).join("");

async function expectNoA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(A11Y_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

async function askForCode(page: Page, email: string) {
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
}

async function signIn(page: Page, from = "/days", email = OWNER) {
  await page.goto(from);
  await askForCode(page, email);
  await page.getByLabel("Six-digit code").fill(CODE);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("every page asks for sign-in first, and keeps the way back", async ({ page }) => {
  await page.goto("/days");
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.goto("/days/2024-07-16");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fdays%2F2024-07-16$/);
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  // Live mode never shows the fixtures, or their synthetic-data note.
  await expect(page.getByTestId("synthetic-note")).toHaveCount(0);
  await expect(page.getByTestId("day-row")).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);
});

test("the owner signs in with the emailed code, reads live briefs, and signs out", async ({ page }) => {
  // The brief's own words are read here, so as a reader with practice mode off (practice-coverage.spec.ts holds it back).
  await practiceOff(page);
  await page.goto("/days/2024-07-16");
  await askForCode(page, OWNER);

  await expect(page.getByRole("heading", { level: 1, name: "Enter your code" })).toBeVisible();
  await expect(page.getByTestId("sign-in-notice")).toHaveText(`If ${OWNER} has an account, we’ve emailed it a six-digit code.`);
  const code = page.getByLabel("Six-digit code");
  await expect(code).toBeFocused();
  await expect(code).toHaveAttribute("inputmode", "numeric");
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);

  // A wrong code: announced, tied to the field, and the field is ready to retype.
  await code.fill("111111");
  await page.getByRole("button", { name: "Sign in" }).click();
  const error = page.getByTestId("sign-in-error");
  await expect(error).toHaveAttribute("role", "alert");
  await expect(error).toHaveText("That code is wrong or has expired. Check it is the newest code, or send a new one.");
  await expect(code).toHaveAttribute("aria-invalid", "true");
  await expect(code).toHaveAttribute("aria-describedby", /code-error/);
  await expect(code).toBeFocused();
  await expectNoA11yViolations(page);

  // The right code: back to the page that was asked for.
  await code.fill("246 810");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/days\/2024-07-16$/);
  // A client-side navigation commits the new title a frame after the page (Next's metadata),
  // so wait for it before axe, which would otherwise catch the page untitled in between.
  await expect(page).toHaveTitle("Tuesday, July 16, 2024, unusual | Market Close Analyst");
  // One account line shows: the header on a wide screen, the page's foot on a phone.
  await expect(accountLine(page)).toHaveCount(1);
  await expect(accountLine(page)).toHaveAttribute("data-testid", page.viewportSize()!.width <= 640 ? "account-footer" : "account");
  await expect(accountLine(page)).toContainText(`Signed in as ${OWNER}`);
  await expect(page.locator("article.card").first()).toBeVisible();
  await expect(page.getByTestId("synthetic-note")).toHaveCount(0);
  // The written brief is read from the live row (rendered, validator, pack_hash) and shown.
  await expect(page.getByTestId("brief-status")).toHaveText("Written brief, checked against the numbers");
  const rendered = written.briefs.find((b) => b.date === "2024-07-16")!.rendered;
  await expect(page.getByTestId("brief").getByRole("heading", { level: 2 })).toHaveText(text(rendered.headline));
  await expect(page.getByTestId("brief-withheld")).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await expectNoA11yViolations(page);

  await page.goto("/days");
  await expect(page.getByTestId("day-row")).toHaveCount(fixtures.briefs.length);
  // The list reads SPY's row from the glance.
  const listRow = (date: string) => page.getByTestId("day-row").filter({ has: page.locator(`a[href="/days/${date}"]`) });
  await expect(listRow("2024-07-16").getByTestId("spy-move")).toContainText("−4.42%");
  // The stand-in's list marks 2024-10-11 as SPY's record: the longest badge still fits a 320px screen.
  const record = listRow("2024-10-11").getByTestId("spy-rarity");
  await expect(record).toHaveAttribute("data-kind", "record");
  await expect(record).toHaveText("Rarest on record");
  await expectNoSidewaysScroll(page);
  await page.getByRole("link", { name: "Quiet", exact: true }).click();
  await expect(page).toHaveURL(/verdict=quiet/);
  await expect(page).toHaveTitle("Trading days | Market Close Analyst");
  await expect(page.getByTestId("day-row")).toHaveCount(
    fixtures.briefs.filter((b) => b.data_pack.chance.verdict === "quiet").length,
  );
  await expectNoA11yViolations(page);

  // Signed in, the sign-in page steps aside.
  await page.goto("/sign-in");
  await expect(page).toHaveURL(/\/days$/);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in\?signed_out=1$/);
  await expect(page.getByRole("status")).toHaveText("You’re signed out.");
  await expect(page.getByTestId(/^account(-footer)?$/)).toHaveCount(0);
  await page.goto("/days");
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("an address with no account reads exactly like one with an account", async ({ page }) => {
  await page.goto("/sign-in");
  await askForCode(page, "stranger@example.com");
  await expect(page.getByRole("heading", { level: 1, name: "Enter your code" })).toBeVisible();
  await expect(page.getByTestId("sign-in-notice")).toHaveText(
    "If stranger@example.com has an account, we’ve emailed it a six-digit code.",
  );
  await expect(page.getByTestId("sign-in-error")).toHaveCount(0);
  // Its code fails the same way a wrong code does.
  await page.getByLabel("Six-digit code").fill(CODE);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByTestId("sign-in-error")).toHaveText(/^That code is wrong or has expired/);
});

test("too many requests, too many tries, and a mistyped address each say so", async ({ page }) => {
  await page.goto("/sign-in");
  await askForCode(page, "busy@example.com");
  await expect(page.getByTestId("sign-in-error")).toHaveText("Too many requests from this connection. Wait a few minutes, then try again.");
  await expect(page.getByLabel("Email address")).toHaveValue("busy@example.com");

  await page.getByLabel("Email address").fill("owner.example.com");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByTestId("sign-in-error")).toHaveText("Enter your email address, like name@example.com.");
  await expect(page.getByLabel("Email address")).toHaveAttribute("aria-invalid", "true");
  await expectNoA11yViolations(page);

  await askForCode(page, OWNER);
  await page.getByLabel("Six-digit code").fill("999999");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByTestId("sign-in-error")).toHaveText("Too many tries. Wait a few minutes, then try again with the newest code.");

  await page.getByLabel("Six-digit code").fill("12345");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByTestId("sign-in-error")).toHaveText("Enter the six digits from the email.");

  await page.getByRole("button", { name: "Send a new code" }).click();
  await expect(page.getByTestId("sign-in-notice")).toContainText("a new code is on its way");
  await page.getByRole("button", { name: "Use a different email" }).click();
  await expect(page.getByLabel("Email address")).toHaveValue(OWNER);
  await expect(page.getByLabel("Email address")).toBeFocused();
});

test("a live day with no written brief yet shows its statistics, with no notice", async ({ page }) => {
  await signIn(page, `/days/${NOT_WRITTEN_YET}`);
  await expect(page).toHaveURL(new RegExp(`/days/${NOT_WRITTEN_YET}$`));
  await expect(page.getByTestId("brief-status")).toHaveText("Statistics only, no explanation yet");
  await expect(page.getByTestId("brief")).toHaveCount(0);
  await expect(page.getByTestId("brief-withheld")).toHaveCount(0);
  await expect(page.getByTestId("written-why")).toHaveCount(0);
  await expect(page.getByTestId("brief-sources")).toHaveCount(0);
  await expect(page.locator("article.tile").first()).toBeVisible();
});

test("signing in from the day list lands on the day list", async ({ page }) => {
  await signIn(page);
  await expect(page).toHaveURL(/\/days$/);
  await expect(page.getByTestId("day-row")).toHaveCount(fixtures.briefs.length);
});

// The header row's room does not depend on the reader's address. On a wide screen it is one row and only the address
// gives way; on a narrower one the account takes a row of its own; on a phone it is at the page's foot.
test("signed in with a long address, nothing in the header overlaps or runs past the page's edge", async ({ page }, info) => {
  test.skip(info.project.name !== "live-desktop", "sets its own widths");
  await signIn(page, "/days", LONG_ADDRESS);
  await expect(page).toHaveURL(/\/days$/);
  await expect(accountLine(page)).toContainText(LONG_ADDRESS);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1152, 1151, 1280, 390, 320]) {
    await page.setViewportSize({ width, height: 768 });
    const seen = await page.evaluate(() => {
      const parts = [...document.querySelectorAll<HTMLElement>(
        "header .site-name, header a, header .search-link svg, header .account__who, header .account button, .account--footer .account__who, .account--footer button",
      )].filter((e) => e.getClientRects().length > 0);
      const box = (e: Element) => e.getBoundingClientRect();
      const name = (e: Element) => e.textContent!.trim() || e.tagName;
      const overlaps = parts.flatMap((a, i) => parts.slice(i + 1)
        .filter((b) => !a.contains(b) && !b.contains(a) && box(a).left < box(b).right - 0.5 && box(b).left < box(a).right - 0.5
          && box(a).top < box(b).bottom - 0.5 && box(b).top < box(a).bottom - 0.5)
        .map((b) => `${name(a)} / ${name(b)}`));
      return {
        overlaps,
        pastTheEdge: parts.filter((e) => box(e).left < 0 || box(e).right > document.documentElement.clientWidth + 0.5).map(name),
        // Words wider than their own link, or a magnifier squeezed: only the address may give way.
        squeezed: parts.filter((e) => !e.matches(".account__who") && (e.scrollWidth > e.clientWidth + 1 || (e.matches("svg") && box(e).width < 16))).map(name),
        sideways: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(seen, `at ${width}px`).toEqual({ overlaps: [], pastTheEdge: [], squeezed: [], sideways: 0 });
    await expect(accountLine(page).getByRole("button", { name: "Sign out" })).toBeVisible();
    if (width >= 1152) expect(await page.locator("header").evaluate((e) => e.getBoundingClientRect().height), `one row at ${width}px`).toBeLessThan(60);
  }
});

// Requirement changed by the planner's decision for Markets today (unit 3). This test used to ask for the first card
// tile half in view at 1280x768 (tile top <= ~660). The strip now sits at the top of every day, the same place on
// every day, so on this day the tile starts at 822. What it still guards: a no-brief day wastes no space before the
// cards. The cards heading is wholly in the first screen with room under it (the planner's ruling: its bottom edge at
// least 16px above the screen's foot, not merely a sliver in view), nothing empty sits between the strip and it (only
// the events note that renders, in a gap measured at 69px), the notices line is under the heading, and there is no
// empty column beside anything.
test("a day with no written brief wastes no space: Markets today, the events note, then the cards heading, whole, in the first screen", async ({ page }, info) => {
  test.skip(info.project.name === "live-320", "a laptop screen: the question is the first screen at 1280x768");
  // A laptop screen, on the live day with statistics only (no written brief yet).
  await page.setViewportSize({ width: 1280, height: 768 });
  const day = NOT_WRITTEN_YET;
  await signIn(page, `/days/${day}`);
  await expect(page).toHaveURL(new RegExp(`/days/${day}$`));
  await expect(page.getByTestId("brief")).toHaveCount(0);
  await expect(page.getByTestId("market-strip")).toBeVisible();
  await expect(page.getByTestId("events-none")).toBeVisible();
  await expect(page.locator("#cards-title")).toBeInViewport();

  // Between the strip and the cards heading: only what renders (this day, the one-line events note), and no more space
  // than its line and the usual section spacing.
  const between = await page.evaluate(() => {
    const strip = document.querySelector("[data-testid=market-strip]")!.getBoundingClientRect();
    const head = document.querySelector("#cards-title")!.getBoundingClientRect();
    const inGap = [...document.querySelectorAll("body *")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.height > 0 && r.top >= strip.bottom - 1 && r.bottom <= head.top + 1;
    });
    // Outermost only: an element whose parent is also in the gap is part of it.
    const outer = inGap.filter((e) => !inGap.includes(e.parentElement!));
    const notices = document.querySelector("[data-testid=day-notices]")!;
    return {
      gap: head.top - strip.bottom,
      headBottom: head.bottom,
      what: outer.map((e) => e.getAttribute("data-testid") ?? e.tagName.toLowerCase()),
      noticesUnderHead: !!(document.querySelector("#cards-title")!.compareDocumentPosition(notices) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  });
  expect(between.what).toEqual(["events-none"]);
  expect(between.gap).toBeLessThanOrEqual(72);
  // The whole heading, with at least 16px of the screen under it.
  expect(between.headBottom).toBeLessThanOrEqual(768 - 16);
  expect(between.noticesUnderHead).toBe(true);

  // No empty column: with no story, there is no top block to sit beside.
  await expect(page.getByTestId("day-top")).toHaveCount(0);
  await expect(page.locator(".day-top--beside")).toHaveCount(0);
});

test("a live server with a setting missing shows nothing but the problem", async ({ page }) => {
  for (const path of ["/days", "/days/2024-07-16", "/sign-in", "/calls"]) {
    await page.goto(`http://localhost:3102${path}`);
    await expect(page.getByTestId("config-error")).toContainText("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are not set");
    await expect(page).toHaveTitle("Not set up | Market Close Analyst");
    await expect(page.getByTestId("day-row")).toHaveCount(0);
    await expect(page.locator("article.card")).toHaveCount(0);
    await expect(page.getByTestId("synthetic-note")).toHaveCount(0);
    await expect(page.getByLabel("Email address")).toHaveCount(0);
  }
});

test("in fixture mode, the sign-in page says sign-in is off", async ({ page }) => {
  await page.goto("http://localhost:3100/sign-in");
  await expect(page.getByRole("heading", { level: 1, name: "Sign-in is off" })).toBeVisible();
  await expect(page.getByTestId("synthetic-note")).toBeVisible();
  await expectNoA11yViolations(page);
});
