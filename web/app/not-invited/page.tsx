import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { forReader } from "@/components/ForReader";
import { configOrError } from "@/lib/config";
import { currentReader, mayRead } from "@/lib/auth";
import { SignOutButton } from "@/components/SignOutButton";
import { signOutAction } from "../sign-in/actions";

/** The layout shows a configuration error in place of the page; the title says so too. */
export async function generateMetadata(): Promise<Metadata> {
  if ("error" in configOrError()) return { title: "Not set up" };
  const r = await currentReader();
  return { title: r?.kind === "user" && r.access === "unknown" ? "Access not checked" : "Not invited" };
}

/**
 * Where a signed-in account without access lands (lib/auth.ts requireReader).
 * It works out access again rather than trusting how it was reached, and
 * shows no market data: only what happened and the way out, which is to sign
 * out and use the invited account.
 */
async function NotInvitedPage() {
  const reader = await currentReader();
  if (!reader) redirect("/sign-in");
  if (mayRead(reader)) redirect("/days");
  if (reader.kind !== "user") redirect("/days");

  const unknown = reader.access === "unknown";
  return (
    <div className="sign-in" data-testid={unknown ? "access-unknown" : "not-invited"}>
      {unknown ? (
        <>
          <h1>Access couldn’t be checked</h1>
          <p className="sign-in__lede">
            The check of who may read this app didn’t answer just now. Try again in a moment.
          </p>
          <p><Link className="button button--primary" href="/days">Try again</Link></p>
        </>
      ) : (
        <>
          <h1>This account isn’t invited</h1>
          {/* The shared guest account off the invite list: the owner has switched guests off, or skipped that step.
              Named "a guest", never by its address. */}
          {reader.guest ? (
            <p className="sign-in__lede">
              You’re signed in as a guest, but guest access isn’t switched on. Tell the person who gave you the password.
            </p>
          ) : (
            <p className="sign-in__lede">
              {reader.email ? <>You’re signed in as <strong className="account__email">{reader.email}</strong>. </> : null}
              This app is open to invited readers only. Ask the owner to add the email your invite should use, or sign
              out and use the account you were invited with.
            </p>
          )}
        </>
      )}
      <form action={signOutAction}>
        <SignOutButton className={unknown ? "button button--quiet" : "button button--primary"} data-testid="not-invited-sign-out">
          {unknown ? "Sign out" : "Sign out and use another account"}
        </SignOutButton>
      </form>
    </div>
  );
}

export default forReader(NotInvitedPage);
