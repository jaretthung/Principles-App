import { SearchBox } from "@/components/SearchBox";

/** The field lives here, not in the page, so it keeps its identity while the query in the URL changes. */
export default function SearchLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="search" data-testid="search">
      <h1>Search</h1>
      <SearchBox>{children}</SearchBox>
    </div>
  );
}
