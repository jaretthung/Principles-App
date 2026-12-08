/** Markup without the glossary popovers (each <Term>'s hidden sentence), so a test reads the line as a reader sees it. */
export const withoutPopovers = (html: string): string =>
  html.replace(/<span popover="auto"[^>]*>[\s\S]*?<\/button><\/span><\/span>/g, "");

/** The visible words of server-rendered markup: no popovers, no tags. */
export const textOf = (html: string): string =>
  withoutPopovers(html).replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#x27;/g, "'");
