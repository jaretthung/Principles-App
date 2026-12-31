import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isValidElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signOutAction } from "@/app/sign-in/actions";
import { AccountLine } from "@/components/AccountLine";
import { SignOutButton } from "@/components/SignOutButton";
import { NOBODY, drawnFor, emptyPageMemory, remembered, signedOut } from "@/lib/page-memory";

vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), currentReader: async () => ({ kind: "user", email: "me@example.com", access: "none", guest: false }) }));

/* What the page remembers of its reader goes when they sign out. That the next one on the same tab finds none of it, by
   a sign-out or a session that ended, is the browser's to show (tests/e2e/sign-in.spec.ts). */

const holds = (node: ReactNode, type: unknown): boolean =>
  Array.isArray(node) ? node.some((n) => holds(n, type))
    : isValidElement<{ children?: ReactNode }>(node) && (node.type === type || holds(node.props.children, type));

describe("the page's memory of its reader", () => {
  it("one emptying empties everything that was handed in", () => {
    const a = vi.fn(), b = vi.fn();
    remembered(a);
    remembered(b);
    emptyPageMemory();
    expect([a, b].map((f) => f.mock.calls.length)).toEqual([1, 1]);
  });

  /** What drawing for each in turn does: how often the memory was emptied and the page loaded anew so far. */
  const drawn = (steps: readonly (string | (() => void))[]) => {
    const emptied = vi.fn(), reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    signedOut(); // whatever an earlier test drew
    remembered(emptied);
    return steps.map((s) => { if (typeof s === "string") drawnFor(s); else s(); return [emptied.mock.calls.length, reload.mock.calls.length]; });
  };
  afterEach(() => vi.unstubAllGlobals());

  it("a page drawn for another reader than the one before empties it and loads anew; the first, and the same one again, do not", () => {
    expect(drawn(["me@example.com", "me@example.com", "guest", "guest", "me@example.com"])).toEqual([[0, 0], [0, 0], [1, 1], [1, 1], [2, 2]]);
  });

  it("so does the sign-in form where a reader was; signing out and in again in this tab needs no load", () => {
    expect(drawn(["me@example.com", NOBODY, NOBODY, "guest"])).toEqual([[0, 0], [1, 1], [1, 1], [1, 1]]);
    expect(drawn(["me@example.com", signedOut, NOBODY, "guest"])).toEqual([[0, 0], [1, 0], [1, 0], [1, 0]]);
  });

  it("every page says whom it is drawn for; the sign-in form says nobody", () => {
    const root = join(__dirname, "..", "..");
    const pages = readdirSync(join(root, "app"), { recursive: true, encoding: "utf8" }).filter((f) => /(^|\/)(page|not-found)\.tsx$/.test(f));
    expect(pages.length).toBeGreaterThan(14);
    const bare = pages.filter((f) => !/^export default forReader\(\w+\);$/m.test(readFileSync(join(root, "app", f), "utf8")));
    expect(bare).toEqual(["sign-in/page.tsx"]);
    expect(readFileSync(join(root, "components", "SignInForm.tsx"), "utf8")).toContain("drawnFor(NOBODY)");
  });

  it("a Sign out button empties it as it is pressed, before the server answers, and still submits its form", () => {
    expect(SignOutButton({ className: "x", children: "Sign out" }).props).toMatchObject({ type: "submit", className: "x", onClick: signedOut });
  });

  it("the account line, and the page of an account that isn't invited, sign out by that button", async () => {
    const user = { kind: "user", email: "me@example.com", access: "none", guest: false } as const;
    expect(holds(AccountLine({ user, signOut: signOutAction }), SignOutButton)).toBe(true);
    const { default: NotInvited } = await import("@/app/not-invited/page");
    expect(holds(await NotInvited(), SignOutButton)).toBe(true);
  });
});
