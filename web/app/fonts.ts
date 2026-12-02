import localFont from "next/font/local";

/**
 * Source Sans 3, the Latin subset (it holds the true minus, €, ™ and the
 * arrows), served from this app and preloaded.
 *
 * "optional": if the font isn't there within the first moments of a visit,
 * that page stays in the fallback and the font is used from the next page on,
 * so its arrival never moves a line. The fallback ("Source Sans Fallback" in
 * globals.css) is Arial or a metric twin (Liberation Sans, Helvetica), scaled
 * to Source Sans's size and line metrics, so the two set text alike.
 *
 * next/font names the family after this constant, so it must not be a word
 * the system knows: called "sans", Chrome dropped a late font and then set the
 * page in the system's own sans-serif (wider, unscaled) instead of the fallback,
 * and every wrapped line moved.
 */
export const sourceSans3 = localFont({
  src: [
    { path: "../node_modules/@fontsource-variable/source-sans-3/files/source-sans-3-latin-wght-normal.woff2", weight: "200 900", style: "normal" },
    { path: "../node_modules/@fontsource-variable/source-sans-3/files/source-sans-3-latin-wght-italic.woff2", weight: "200 900", style: "italic" },
  ],
  variable: "--font-sans",
  display: "optional",
  adjustFontFallback: false,
  fallback: ["Source Sans Fallback", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
});
