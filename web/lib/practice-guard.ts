/**
 * What is asked of a form posted to an event's practice page before its body is read (proxy.ts): it comes from this
 * site, and it does not say it is large. Next.js checks a Server Action's Origin itself, but lets one through that has
 * none, answers a withheld one ("null", a browser or an extension that hides the referrer) with a bare error, and reads
 * up to 1 MB. Every browser sends Origin with a POST, so another site's, a withheld one and none are all refused here,
 * with a page that says so and leads back. A form that gives no length is let through: the cap guards against little,
 * and a host that dropped the header would stop every answer.
 */
const PRACTICE = /^\/days\/\d{4}-\d{2}-\d{2}\/practice\/[a-z0-9-]{1,120}$/;

/**
 * The reason is 500 characters, at most 3 bytes each, and travels twice when a form is sent again: after a refusal
 * Next.js posts the answer before along with the new one. The rest is the form's own framing.
 */
export const MAX_FORM_BYTES = 8 * 1024;

export const STOPPED = {
  title: "Your answer was not read",
  text: "Your browser or the connection stopped it on the way. Nothing was saved. You can start again, or go back to the event, which can show how it went without this page.",
} as const;

/** The refusal, or null when the request may go on: any other page, any other method, and a form that passes. */
export function refusePractice(req: { method: string; url: string; headers: Headers }): Response | null {
  const url = new URL(req.url);
  if (req.method !== "POST" || !PRACTICE.test(url.pathname)) return null;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let from: string | null = null;
  try {
    from = new URL(req.headers.get("origin") ?? "").host;
  } catch {
    from = null;
  }
  const small = !(Number(req.headers.get("content-length")) > MAX_FORM_BYTES);
  if (from !== null && from === host && small) return null;
  // The path is matched above, so it holds nothing to escape.
  const [, , date, , event] = url.pathname.split("/");
  const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="robots" content="noindex"><title>${STOPPED.title}</title></head>`
    + `<body style="font: 1.125rem/1.5 system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem"><main><h1>${STOPPED.title}</h1><p>${STOPPED.text}</p>`
    + `<p><a href="${url.pathname}">Start again</a></p><p><a href="/days/${date}?event=${event}">Back to the event</a></p></main></body></html>`;
  return new Response(page, { status: small ? 403 : 413, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
