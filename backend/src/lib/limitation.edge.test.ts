import { afterEach, describe, expect, it } from "vitest";
import { computeLimitation, LIMITATION_ARTICLES, LimitationError } from "./limitation";

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LimitationError);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).name).toBe("LimitationError");
    return (e as LimitationError).code;
  }
  return undefined;
}

describe("LIMITATION_ARTICLES", () => {
  it("exports exactly the AC articles with their periods", () => {
    const table = Object.fromEntries(LIMITATION_ARTICLES.map((a) => [a.article, a.period]));
    expect(table).toEqual({
      "54": { years: 3 },
      "58": { years: 3 },
      "65": { years: 12 },
      "113": { years: 3 },
      "116(a)": { days: 90 },
      "116(b)": { days: 30 },
      "117": { days: 30 },
      "123": { days: 30 },
      "136": { years: 12 },
      "137": { years: 3 },
    });
    for (const a of LIMITATION_ARTICLES) expect(a.description.trim()).not.toBe("");
  });
});

describe("computeLimitation edge cases", () => {
  const originalTZ = process.env.TZ;
  afterEach(() => {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  });

  it("returns the full result shape with normalized start date", () => {
    const r = computeLimitation({ article: "116(b)", startDate: "2024-01-01" });
    expect(r).toMatchObject({
      article: "116(b)",
      period: { days: 30 },
      startDate: "01/01/2024",
      lastDate: "31/01/2024",
    });
    expect(r.description).toBe(LIMITATION_ARTICLES.find((a) => a.article === "116(b)")!.description);
    expect(r.rule).not.toMatch(/section 4/i);
  });

  it("accepts single-digit DD/MM and surrounding whitespace", () => {
    expect(computeLimitation({ article: "117", startDate: " 1/2/2024 " }).startDate).toBe("01/02/2024");
  });

  it("returns a copy of the period", () => {
    const r = computeLimitation({ article: "54", startDate: "01/01/2024" });
    r.period.years = 99;
    expect(LIMITATION_ARTICLES.find((a) => a.article === "54")!.period).toEqual({ years: 3 });
  });

  it.each([
    ["54", "15/03/2021", "15/03/2024"],
    ["58", "31/12/2020", "31/12/2023"],
    ["65", "01/01/2000", "01/01/2012"],
    ["136", "29/02/2020", "29/02/2032"],
    ["137", "29/02/2020", "28/02/2023"],
    ["113", "28/02/2021", "28/02/2024"],
    ["116(a)", "31/12/2023", "30/03/2024"],
    ["116(a)", "31/12/2022", "31/03/2023"],
    ["116(b)", "15/12/2023", "14/01/2024"],
    ["117", "01/02/2024", "02/03/2024"],
    ["123", "01/02/2023", "03/03/2023"],
    ["123", "31/12/2099", "30/01/2100"],
  ])("article %s from %s ends on %s", (article, startDate, lastDate) => {
    expect(computeLimitation({ article, startDate }).lastDate).toBe(lastDate);
  });

  it("accepts article spelled with prefix, case and spaces", () => {
    expect(computeLimitation({ article: "Article 116(A)", startDate: "01/01/2024" }).article).toBe("116(a)");
    expect(computeLimitation({ article: " 116 (b) ", startDate: "01/01/2024" }).article).toBe("116(b)");
  });

  it("section 4: rolls past consecutive closed days given in mixed formats", () => {
    const r = computeLimitation({
      article: "117",
      startDate: "01/12/2023",
      closedDays: ["31/12/2023", " 2024-01-01 ", "2/1/2024"],
    });
    expect(r.lastDate).toBe("03/01/2024");
    expect(r.rule).toMatch(/section 4/i);
    expect(r.rule).toContain("31/12/2023");
  });

  it("section 4: stops at the first open day, ignoring non-consecutive closed days", () => {
    const r = computeLimitation({
      article: "117",
      startDate: "01/01/2024",
      closedDays: ["31/01/2024", "02/02/2024", "15/01/2024"],
    });
    expect(r.lastDate).toBe("01/02/2024");
  });

  it("section 4: closed days not on the last date have no effect", () => {
    const r = computeLimitation({ article: "117", startDate: "01/01/2024", closedDays: ["01/02/2024", "30/01/2024"] });
    expect(r.lastDate).toBe("31/01/2024");
    expect(r.rule).not.toMatch(/section 4/i);
    expect(computeLimitation({ article: "117", startDate: "01/01/2024", closedDays: [] }).lastDate).toBe("31/01/2024");
  });

  it("section 4: handles a long vacation and duplicate closed days", () => {
    const closed: string[] = [];
    for (let d = 1; d <= 31; d++) closed.push(`${d}/05/2024`, `2024-05-${String(d).padStart(2, "0")}`);
    const r = computeLimitation({ article: "117", startDate: "01/04/2024", closedDays: closed });
    expect(r.lastDate).toBe("01/06/2024");
  });

  it("rejects invalid closed days with invalid_date", () => {
    expect(codeOf(() => computeLimitation({ article: "117", startDate: "01/01/2024", closedDays: ["31/02/2024"] }))).toBe(
      "invalid_date",
    );
    expect(codeOf(() => computeLimitation({ article: "117", startDate: "01/01/2024", closedDays: ["tomorrow"] }))).toBe(
      "invalid_date",
    );
  });

  it.each([
    "",
    "   ",
    "29/02/2023",
    "2023-02-29",
    "31/04/2024",
    "00/01/2024",
    "01/13/2024",
    "2024-13-01",
    "2024-00-10",
    "2024/01/01",
    "01-01-2024",
    "1/1/24",
    "2024-1-5",
    "2024-01-01T00:00:00Z",
  ])("rejects start date %j with invalid_date", (startDate) => {
    expect(codeOf(() => computeLimitation({ article: "54", startDate }))).toBe("invalid_date");
  });

  it("rejects nullish start date with invalid_date", () => {
    expect(codeOf(() => computeLimitation({ article: "54", startDate: undefined as unknown as string }))).toBe(
      "invalid_date",
    );
  });

  it("accepts leap day 29/02/2024 and both date formats equally", () => {
    expect(computeLimitation({ article: "123", startDate: "29/02/2024" }).lastDate).toBe("30/03/2024");
    expect(computeLimitation({ article: "123", startDate: "2024-02-29" }).lastDate).toBe("30/03/2024");
  });

  it.each(["", "1", "116", "116(c)", "999", "Article", "54a"])("rejects article %j with unknown_article", (article) => {
    expect(codeOf(() => computeLimitation({ article, startDate: "01/01/2024" }))).toBe("unknown_article");
  });

  it("rejects nullish article with unknown_article", () => {
    expect(codeOf(() => computeLimitation({ article: null as unknown as string, startDate: "01/01/2024" }))).toBe(
      "unknown_article",
    );
  });

  it("gives identical results in every process time zone", () => {
    const run = () =>
      [
        computeLimitation({ article: "116(a)", startDate: "31/12/2023" }),
        computeLimitation({ article: "54", startDate: "2024-03-31" }),
        computeLimitation({ article: "117", startDate: "01/03/2024", closedDays: ["31/03/2024"] }),
      ].map((r) => `${r.startDate}-${r.lastDate}`);
    process.env.TZ = "UTC";
    const base = run();
    for (const tz of ["Asia/Kolkata", "America/Los_Angeles", "Pacific/Kiritimati", "Pacific/Pago_Pago", "Europe/London"]) {
      process.env.TZ = tz;
      expect(run()).toEqual(base);
    }
    expect(base).toEqual(["31/12/2023-30/03/2024", "31/03/2024-31/03/2027", "01/03/2024-01/04/2024"]);
  });
});
