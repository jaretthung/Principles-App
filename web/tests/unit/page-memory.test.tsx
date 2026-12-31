import { isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { signOutAction } from "@/app/sign-in/actions";
import { AccountLine } from "@/components/AccountLine";
import { SignOutButton } from "@/components/SignOutButton";
import { emptyPageMemory, remembered } from "@/lib/page-memory";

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

  it("a Sign out button empties it as it is pressed, before the server answers, and still submits its form", () => {
    expect(SignOutButton({ className: "x", children: "Sign out" }).props).toMatchObject({ type: "submit", className: "x", onClick: emptyPageMemory });
  });

  it("the account line, and the page of an account that isn't invited, sign out by that button", async () => {
    const user = { kind: "user", email: "me@example.com", access: "none", guest: false } as const;
    expect(holds(AccountLine({ user, signOut: signOutAction }), SignOutButton)).toBe(true);
    const { default: NotInvited } = await import("@/app/not-invited/page");
    expect(holds(await NotInvited(), SignOutButton)).toBe(true);
  });
});
