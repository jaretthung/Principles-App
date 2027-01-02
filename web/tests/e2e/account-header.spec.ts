import { expect, test, type Page } from "@playwright/test";
import { accountLine } from "./account";

// The live server, named here: the WebKit projects' own is the fixtures one. Each engine shrinks a row its own way, so
// this runs in Chromium (live-desktop) and in Safari's engine (webkit).
test.use({ baseURL: "http://localhost:3101" });

const OWNER = "owner@example.com";
const LONG_ADDRESS = "a.rather.long.name.for.an.address.in.a.header@example.com";
const CODE = "246810";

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

// The header row's room does not depend on the reader's address. On a wide screen it is one row and only the address
// gives way; on a narrower one the account takes a row of its own; on a phone it is at the page's foot.
test("signed in with a long address, nothing in the header overlaps or runs past the page's edge", async ({ page }, info) => {
  test.skip(!["live-desktop", "webkit"].includes(info.project.name), "sets its own widths, 390 and 320 among them");
  await signIn(page, "/days", LONG_ADDRESS);
  await expect(page).toHaveURL(/\/days$/);
  await expect(accountLine(page)).toContainText(LONG_ADDRESS);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1152, 1151, 1280, 744, 390, 320]) {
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
    // A small tablet held upright: the pages beside the name, the account under them, each link wide enough for a finger.
    if (width === 744) {
      expect(await page.locator("header").evaluate((e) => e.getBoundingClientRect().height), "two rows at 744px").toBeLessThan(115);
      const narrow = await page.locator(".site-nav__link").evaluateAll((ls) => ls.filter((l) => l.getBoundingClientRect().width < 44).map((l) => l.textContent));
      expect(narrow, "under 44px wide at 744px").toEqual([]);
    }
  }
});
