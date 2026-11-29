import Link from "next/link";

export default function NotFound() {
  return (
    <>
      <h1>No brief for that day</h1>
      <p>
        Briefs exist only for trading days the daily job has run. <Link href="/days">See all trading days</Link>.
      </p>
    </>
  );
}
