import type { Reader } from "@/lib/auth";

/**
 * Who is signed in, in the header, with the way out. Display only: access is decided where data is read
 * (lib/auth.ts). The shared guest account is named "guest", never by its address (lib/auth.ts keeps none for it);
 * the words beside a badge are hidden on a phone, so "Guest" is a badge, shown at every width.
 */
export function AccountLine({ user, signOut }: {
  user: Extract<Reader, { kind: "user" }>;
  signOut: () => Promise<void>;
}) {
  return (
    <form action={signOut} className="account" data-testid="account">
      {user.guest ? (
        <>
          <span className="account__who">Signed in as</span>
          <span className="account__role" data-testid="guest-badge">Guest</span>
        </>
      ) : (
        <span className="account__who" title={user.email ?? undefined}>
          Signed in{user.email ? <> as <span className="account__email">{user.email}</span></> : null}
        </span>
      )}
      {user.access === "reader" && !user.guest && (
        <span className="account__role" data-testid="reader-badge">Invited reader</span>
      )}
      <button type="submit" className="button button--quiet">Sign out</button>
    </form>
  );
}
