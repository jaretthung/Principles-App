import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { readConfig } from "@/lib/config";
import { currentReader } from "@/lib/auth";
import { safeNext } from "@/lib/auth-shared";
import { SignInForm } from "@/components/SignInForm";
import { signInAction } from "./actions";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; signed_out?: string }>;
}) {
  const { next: rawNext, signed_out } = await searchParams;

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

  return <SignInForm action={signInAction} next={next === "/days" ? undefined : next} signedOut={signed_out === "1"} />;
}
