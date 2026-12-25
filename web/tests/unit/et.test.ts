import { describe, expect, it } from "vitest";
import { dayBefore, etToday } from "@/lib/et";

describe("etToday: the date in New York", () => {
  it("either side of midnight New York, in winter (UTC−5)", () => {
    expect(etToday(Date.parse("2024-12-04T04:59:59Z"))).toBe("2024-12-03");
    expect(etToday(Date.parse("2024-12-04T05:00:00Z"))).toBe("2024-12-04");
  });

  it("either side of midnight New York, in summer (UTC−4)", () => {
    expect(etToday(Date.parse("2024-07-17T03:59:59Z"))).toBe("2024-07-16");
    expect(etToday(new Date("2024-07-17T04:00:00Z"))).toBe("2024-07-17");
  });

  it("across a clock change: the spring-forward and fall-back days keep their dates", () => {
    // 2024-03-10: 2 a.m. EST jumps to 3 a.m. EDT (07:00Z). Midnight before is 05:00Z, midnight after is 04:00Z.
    expect(etToday(Date.parse("2024-03-10T04:59:59Z"))).toBe("2024-03-09");
    expect(etToday(Date.parse("2024-03-10T06:59:59Z"))).toBe("2024-03-10");
    expect(etToday(Date.parse("2024-03-10T07:00:00Z"))).toBe("2024-03-10");
    expect(etToday(Date.parse("2024-03-11T03:59:59Z"))).toBe("2024-03-10");
    expect(etToday(Date.parse("2024-03-11T04:00:00Z"))).toBe("2024-03-11");
    // 2024-11-03: 2 a.m. EDT falls back to 1 a.m. EST (06:00Z); the day runs 04:00Z to 05:00Z the next day.
    expect(etToday(Date.parse("2024-11-03T05:30:00Z"))).toBe("2024-11-03");
    expect(etToday(Date.parse("2024-11-03T06:30:00Z"))).toBe("2024-11-03");
    expect(etToday(Date.parse("2024-11-04T04:59:59Z"))).toBe("2024-11-03");
    expect(etToday(Date.parse("2024-11-04T05:00:00Z"))).toBe("2024-11-04");
  });

  it("the market's date, not the server's: 9 p.m. New York is already tomorrow in UTC", () => {
    expect(etToday(Date.parse("2024-12-04T02:00:00Z"))).toBe("2024-12-03");
  });
});

describe("dayBefore: the calendar day before", () => {
  it("across a month, a leap day, a year and a clock change", () => {
    expect(["2024-12-04", "2024-03-01", "2025-01-01", "2024-03-11"].map(dayBefore)).toEqual(["2024-12-03", "2024-02-29", "2024-12-31", "2024-03-10"]);
  });
});
