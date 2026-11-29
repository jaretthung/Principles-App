import "@fontsource-variable/source-sans-3";
import "./globals.css";
import type { Metadata } from "next";
import Link from "next/link";
import { isSynthetic } from "@/lib/briefs";

export const metadata: Metadata = {
  title: { default: "Market Close Analyst", template: "%s | Market Close Analyst" },
  description: "What moved after each close, how rare it was, and how that compares with chance.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        <header className="site-header">
          <div className="site-header__inner">
            <Link className="site-name" href="/days">Market Close Analyst</Link>
            {isSynthetic() && (
              <p className="synthetic-note" data-testid="synthetic-note">
                Synthetic data: a made-up market with planted shocks. Nothing here describes real markets.
              </p>
            )}
          </div>
        </header>
        <main id="main" className="page">{children}</main>
      </body>
    </html>
  );
}
