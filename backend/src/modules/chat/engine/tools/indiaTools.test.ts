import { describe, expect, it } from "vitest";
import { runComputeLimitation, runMapStatuteSection } from "./indiaTools";

const map = (act: string, section: string) =>
  JSON.parse(runMapStatuteSection({ act, section }));
const limit = (args: Record<string, unknown>) =>
  JSON.parse(runComputeLimitation(args));

describe("map_statute_section", () => {
  it("maps IPC 302 to BNS 103(1)", () => {
    const r = map("IPC", "302");
    expect(r.found).toBe(true);
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0].from).toEqual({ act: "IPC", section: "302" });
    expect(r.matches[0].to).toEqual({ act: "BNS", section: "103(1)" });
    expect(typeof r.matches[0].subject).toBe("string");
  });

  it("maps BNS 103(1) back to IPC 302", () => {
    const r = map("BNS", "103(1)");
    expect(r.matches[0].to).toEqual({ act: "IPC", section: "302" });
  });

  it("expands a bare BNS 103 to its sub-sections, trimmed and case-insensitive", () => {
    for (const [act, section] of [["BNS", "103"], [" bns ", "103 "]]) {
      const r = map(act, section);
      expect(r.found).toBe(true);
      const hit = r.matches.find(
        (m: { from: { section: string } }) => m.from.section === "103(1)",
      );
      expect(hit.to).toEqual({ act: "IPC", section: "302" });
      for (const m of r.matches) {
        expect(m.from.act).toBe("BNS");
        expect(m.from.section.startsWith("103")).toBe(true);
      }
    }
    expect(map("ipc", " 302 ").matches[0].to.act).toBe("BNS");
  });

  it("does not expand a bare number that has no base match", () => {
    expect(map("BNS", "99999").found).toBe(false);
    expect(map("BNS", "99999(1)").found).toBe(false);
  });

  it("returns a no-mapping result instead of throwing", () => {
    const r = map("IPC", "99999");
    expect(r.found).toBe(false);
    expect(r.message).toContain("No mapping found");
  });

  it("rejects missing arguments with a plain error", () => {
    expect(JSON.parse(runMapStatuteSection({ act: "IPC" })).error).toBeTruthy();
  });
});

describe("compute_limitation", () => {
  it("computes the last date in DD/MM/YYYY", () => {
    const r = limit({ article: "113", start_date: "15/03/2022" });
    expect(r.lastDate).toBe("15/03/2025");
    expect(r.description).toContain("residuary");
    expect(limit({ article: "113", start_date: "2022-03-15" }).lastDate).toBe(
      "15/03/2025",
    );
  });

  it("extends to the next open day when the last day is closed", () => {
    const r = limit({
      article: "113",
      start_date: "15/03/2022",
      closed_days: ["15/03/2025", "16/03/2025"],
    });
    expect(r.lastDate).toBe("17/03/2025");
    expect(r.rule).toContain("Section 4");
  });

  it("reports an invalid date without a stack", () => {
    const r = limit({ article: "113", start_date: "31/02/2022" });
    expect(r.code).toBe("invalid_date");
    expect(JSON.stringify(r)).not.toContain("at ");
  });

  it("lists valid articles for an unknown article", () => {
    const r = limit({ article: "999", start_date: "15/03/2022" });
    expect(r.code).toBe("unknown_article");
    expect(r.valid_articles.some((a: string) => a.startsWith("113:"))).toBe(true);
  });
});
