import { SignOutButton } from "@/components/SignOutButton";
import type { Reader } from "@/lib/auth";

/**
 * Who is signed in, with the way out: in the header on a wide screen, in a quiet line at the page's foot on a phone,
 * where the header row has no room for it. Display only: access is decided where data is read
 * (lib/auth.ts). The shared guest account is named "guest", never by its address (lib/auth.ts keeps none for it);
 * the words beside a badge are hidden on a phone, so "Guest" is a badge, shown at every width.
 */
export function AccountLine({ user, signOut, place = "header" }: {
  user: Extract<Reader, { kind: "user" }>;
  signOut: () => Promise<void>;
  /** The header on a wide screen, the page's foot on a phone (CSS): one of the two is shown at any width, never both. */
  place?: "header" | "footer";
}) {
  return (
    <form action={signOut} className={`account account--${place}`} data-testid={place === "header" ? "account" : "account-footer"}>
      {user.guest ? (
        <>
          <span className="account__who">Signed in as</span>
          <span className="account__role" data-testid="guest-badge">Guest</span>
        </>
      ) : (
        <span className="account__who" title={user.email ?? undefined}>
          {user.email
            ? <><span className="account__as">Signed in as </span><span className="account__email">{user.email}</span></>
            : "Signed in"}
        </span>
      )}
      {user.access === "reader" && !user.guest && (
        <span className="account__role" data-testid="reader-badge">Invited reader</span>
      )}
      <SignOutButton className="button button--quiet">Sign out</SignOutButton>
    </form>
  );
}
