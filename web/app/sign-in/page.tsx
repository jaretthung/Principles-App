import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { configOrError, googleOrigin, guestEmail, readConfig } from "@/lib/config";
import { currentReader } from "@/lib/auth";
import { safeNext } from "@/lib/auth-shared";
import { SignInForm } from "@/components/SignInForm";
import { googleAction, guestAction, signInAction } from "./actions";

/** The layout shows a configuration error in place of the page; the title says so too. */
export function generateMetadata(): Metadata {
  return { title: "error" in configOrError() ? "Not set up" : "Sign in" };
}

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; signed_out?: string; google?: string }>;
}) {
  const { next: rawNext, signed_out, google } = await searchParams;

  if (readConfig().mode === "fixtures") {
    return (
      <div className="sign-in" data-testid="sign-in-off">
        <h1>Sign-in is off</h1>
        <p className="sign-in__lede">
          This copy shows synthetic fixtures, which need no account. Sign-in is on when the app reads live briefs.
        </p>
        <p><Link href="/days">Go to the trading days</Link></p>
      </div>
    );
  }

  const next = safeNext(rawNext);
  if (await currentReader()) redirect(next);

  return (
    <SignInForm
      action={signInAction}
      next={next === "/days" ? undefined : next}
      signedOut={signed_out === "1"}
      google={googleOrigin() ? googleAction : undefined}
      googleFailed={google === "failed"}
      guest={guestEmail() ? guestAction : undefined}
    />
  );
}
