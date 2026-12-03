import Link from "next/link";
import type { ReactNode } from "react";
import { hrefFor } from "@/lib/entities";

/**
 * A fund's name, linked to its row on the industries board when the board has that fund; plain text otherwise. Never
 * put one inside a link, a button, a summary or a gate: it leads to a page with the fund's numbers.
 */
export function FundLink({ ticker, funds, children }: { ticker: string; funds: ReadonlySet<string>; children: ReactNode }) {
  if (!funds.has(ticker)) return <>{children}</>;
  return <Link href={hrefFor({ kind: "fund", ticker })} data-testid="fund-link" data-ticker={ticker}>{children}</Link>;
}
