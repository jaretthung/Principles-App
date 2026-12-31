/** The page a stopped practice answer leaves, and the one a day that could not be read leaves (error.tsx beside the action). */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const stoppedAnswer = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useParams: () => ({ date: "2023-12-19", event: "cpi-2026-02-25" }), usePathname: () => "/days/2023-12-19/practice/cpi-2026-02-25" }));
vi.mock("@/components/StepPractice", () => ({ stoppedAnswer }));
import Stopped from "../../app/days/[date]/practice/[event]/error";

const drawn = () => renderToStaticMarkup(<Stopped reset={() => {}} />);
const HERE = 'href="/days/2023-12-19/practice/cpi-2026-02-25"', EVENT = 'href="/days/2023-12-19?event=cpi-2026-02-25"';

describe("the practice page, stopped", () => {
  it("an answer that was on its way: nothing was saved, it is still here, and the way back to it comes first", () => {
    stoppedAnswer.mockReturnValue({ goBack: () => {} });
    const html = drawn();
    expect(html).toContain("Nothing was saved. What you wrote and chose is still here until you reload or close this page.");
    const order = [html.indexOf(">Back to your answer</button>"), html.indexOf(HERE), html.indexOf(EVENT)];
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("a page that could not be shown, or a stop it cannot tell from one: no word of an answer", () => {
    stoppedAnswer.mockReturnValue(null);
    const html = drawn();
    expect(html).toContain("This page could not be shown just now");
    expect(html).not.toMatch(/answer|saved|<button/);
    expect(html).toContain(HERE);
    expect(html).toContain(EVENT);
  });
});
