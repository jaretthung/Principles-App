import { expect, test, type Page } from "@playwright/test";
import { largeTextAsSet } from "./card-bar";
import { settled } from "./settled";

// The live server, named here: the WebKit projects' own is the fixtures one. Each engine scrolls to what takes the focus
// in its own way and time, so this runs in Chromium (live-desktop) and in Safari's engine (webkit).
test.use({ baseURL: "http://localhost:3101" });

async function record(page: Page, card: string, reason: string, large = false) {
  await page.goto(`/days/2024-10-11?card=${card}`);
  await expect(page.locator("dialog.detail:modal")).toHaveCount(1);
  if (large) await largeTextAsSet(page);
  await settled(page);
  const call = page.getByTestId("your-call");
  await call.getByText("Make a call from now").click();
  await call.getByRole("radio", { name: "Up" }).check();
  await call.getByLabel("Reason, in a line").fill(reason);
  await call.getByRole("button", { name: "Record my call" }).click();
  await expect(call.getByTestId("call-saved")).toHaveCount(1);
  await expect(page.getByTestId("detail-panel").getByRole("heading", { level: 3, name: "Why it moved" })).toBeFocused();
}

/** Two drawn frames on: whether the line that says it was recorded, and what has the focus, stand whole in the part of the panel that is free. */
const inView = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
  const sheet = document.querySelector("dialog.detail:modal")!, bar = sheet.querySelector(".detail__bar")!;
  const pinned = getComputedStyle(bar).position === "sticky";
  const top = pinned ? bar.getBoundingClientRect().bottom : sheet.getBoundingClientRect().top;
  const whole = (e: Element) => { const r = e.getBoundingClientRect(); return r.top >= top - 1 && r.bottom <= sheet.getBoundingClientRect().bottom + 1; };
  done({ recorded: whole(sheet.querySelector('[data-testid="call-saved"]')!), focus: whole(document.activeElement!) });
}))));

test("a call that opens the explanation leaves its Recorded line in view above the heading; where both can't fit, the heading", async ({ page }, { project }) => {
  test.skip(!["live-desktop", "webkit"].includes(project.name), "sets its own windows");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/days");
  await page.getByLabel("Email address").fill("owner@example.com");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Six-digit code").fill("246810");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/days$/);
  await record(page, "size-acn", "Seen as recorded");
  await expect.poll(() => inView(page)).toEqual({ recorded: true, focus: true });

  // On a small phone in doubled text the two are taller than the screen together: what has the focus is what stays.
  await page.setViewportSize({ width: 320, height: 568 });
  await record(page, "streak-tmo", "Seen as recorded, in large text", true);
  await expect.poll(() => inView(page)).toEqual({ recorded: false, focus: true });
});
