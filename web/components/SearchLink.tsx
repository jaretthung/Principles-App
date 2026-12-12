import Link from "next/link";
import { LinkPending } from "@/components/LinkPending";

/**
 * The way to search, in the site header at every width. A link to /search, so it works without script; on a phone
 * the word gives way to a magnifier beside the site name, and stays the link's name for a screen reader or voice.
 */
export function SearchLink() {
  return (
    <Link className="search-link" href="/search" data-testid="search-link">
      <svg className="search-link__icon" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false">
        <circle cx="8.5" cy="8.5" r="5.75" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M13 13l4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <span className="search-link__text">Search</span>
    <LinkPending /></Link>
  );
}
