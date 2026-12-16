/**
 * The tutor's Content Security Policy (plan: "CSP scoped to /tutor"). The tutor pages show text written by a model
 * and stored from the owner, so a script that slipped into the page would be the costliest mistake: only scripts
 * carrying this request's nonce, and what they load, may run ('strict-dynamic'). Next reads the nonce from the
 * request's header and puts it on its own scripts and styles. The pages are dynamic, so every request gets a new one.
 *
 * Only /tutor and the pages under it. Its API routes answer JSON, and sign-in is its own page. A page reached by a
 * client-side link from elsewhere keeps the document it started in; this guards the tutor pages loaded directly.
 */
export function isTutorPage(pathname: string): boolean {
  return (pathname === "/tutor" || pathname.startsWith("/tutor/")) && !pathname.startsWith("/tutor/api/");
}

export function tutorCsp(nonce: string, dev: boolean): string {
  return [
    "default-src 'self'",
    // React in development reconstructs server error stacks with eval; production uses none.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Development injects styles without a nonce; production's are files or carry it.
    `style-src 'self' ${dev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' data:",
    "font-src 'self'",
    // The answer streams from this site's own route; the browser talks to nothing else.
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** A fresh nonce: 128 random bits, base64. */
export function newNonce(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b));
}
