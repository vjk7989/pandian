import { describe, expect, it } from "vitest";
import statuteData from "../../../../lib/indianStatutes.data.json";
import type { StatuteMapping } from "../../../../lib/indianStatutes";
import { LIMITATION_ARTICLES } from "../../../../lib/limitation";
import {
  INDIA_TOOLS,
  runComputeLimitation,
  runMapStatuteSection,
} from "./indiaTools";

type Ref = { act: string; section: string };
type Match = { from: Ref; to: Ref; subject: string; note?: string };

const ROWS = (statuteData as { rows: StatuteMapping[] }).rows;

const mapRaw = (args: unknown) => runMapStatuteSection(args);
const map = (act: string, section: string) =>
  JSON.parse(runMapStatuteSection({ act, section }));
const limit = (args: unknown) => JSON.parse(runComputeLimitation(args));
const sections = (r: { matches?: Match[] }) =>
  (r.matches ?? []).map((m) => `${m.from.act} ${m.from.section}`).sort();

/** No stack frames, error class names or file paths in what the model sees. */
function expectNoInternals(content: string) {
  expect(content).not.toMatch(/\n\s+at\s/);
  expect(content).not.toMatch(/\bat .*\.(ts|js):\d+/);
  expect(content).not.toContain("LimitationError");
  expect(content).not.toContain("ZodError");
  expect(content).not.toMatch(/stack/i);
}

describe("map_statute_section: bare-number fallback", () => {
  it("does not treat the base number as a prefix (BNS 10 matches neither 100 nor 103(1))", () => {
    const r = map("BNS", "10");
    expect(r.found).toBe(false);
    expect(JSON.stringify(r)).not.toContain("103(1)");
    expect(JSON.stringify(r)).not.toContain('"100"');
  });

  it("does not let BNS 1 or BNS 3 pick up 100s or 300s", () => {
    expect(map("BNS", "1").found).toBe(false);
    expect(sections(map("BNS", "3"))).toEqual(["BNS 3(5)"]);
  });

  it("expands BSA 23 to both 23(1) and 23(2), each pointing at the right IEA section", () => {
    const r = map("BSA", "23");
    expect(r.found).toBe(true);
    expect(sections(r)).toEqual(["BSA 23(1)", "BSA 23(2)"]);
    const byFrom = Object.fromEntries(
      (r.matches as Match[]).map((m) => [m.from.section, m.to]),
    );
    expect(byFrom["23(1)"]).toEqual({ act: "IEA", section: "25" });
    expect(byFrom["23(2)"]).toEqual({ act: "IEA", section: "27" });
  });

  it("only returns sub-sections of the asked act, never the same number in another act", () => {
    // 144 is CrPC 144 (-> BNSS 163) and BNSS 144 (-> CrPC 125).
    expect(map("CrPC", "144").matches).toEqual([
      expect.objectContaining({ from: { act: "CrPC", section: "144" }, to: { act: "BNSS", section: "163" } }),
    ]);
    expect(map("BNSS", "144").matches).toEqual([
      expect.objectContaining({ from: { act: "BNSS", section: "144" }, to: { act: "CrPC", section: "125" } }),
    ]);
  });

  it("does not expand a lettered base: IPC 120 does not return 120B, IPC 354 returns only 354", () => {
    expect(map("IPC", "120").found).toBe(false);
    expect(sections(map("IPC", "354"))).toEqual(["IPC 354"]);
  });

  it("returns nothing for an explicit sub-section that is not in the data", () => {
    expect(map("BNS", "103(2)").found).toBe(false);
    expect(map("BNS", "103(").found).toBe(false);
  });
});

describe("map_statute_section: lettered sections", () => {
  it.each([
    ["IPC", "498A", { act: "BNS", section: "85" }],
    ["IPC", "498a", { act: "BNS", section: "85" }],
    ["IPC", "120B", { act: "BNS", section: "61(2)" }],
    ["IPC", "120b", { act: "BNS", section: "61(2)" }],
    ["IPC", "304A", { act: "BNS", section: "106(1)" }],
    ["IEA", "65B", { act: "BSA", section: "63" }],
    ["CrPC", "41A", { act: "BNSS", section: "35(3)" }],
  ])("%s %s maps to %o", (act, section, to) => {
    const r = map(act, section);
    expect(r.found).toBe(true);
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0].to).toEqual(to);
  });

  it("reports IPC 377 (repealed, no BNS equivalent) as not found instead of guessing", () => {
    const r = map("IPC", "377");
    expect(r.found).toBe(false);
    expect(r.message).toMatch(/unverified/);
  });

  it.each([
    ["BNS", "125(A)", "IPC 337"],
    ["BNS", "125 (A)", "IPC 337"],
    ["BNS", "Section 125(A)", "IPC 337"],
    ["BNS", "125(a)", "IPC 337"],
    ["IPC", "361", "BNS 137(1)(b)"],
    ["BNS", "137(1)(B)", "IPC 361"],
    ["CrPC", "436a", "BNSS 479"],
    ["CrPC", "436A", "BNSS 479"],
    ["IPC", "376ab", "BNS 65(2)"],
  ])("matches %s %s case-insensitively", (act, section, expected) => {
    const r = map(act, section);
    expect(r.found).toBe(true);
    expect(r.matches.map((m: Match) => `${m.to.act} ${m.to.section}`)).toContain(expected);
  });

  it("still misses a sub-section letter that is not in the data", () => {
    expect(map("BNS", "125(C)").found).toBe(false);
  });

  it("maps BNS 61 (bare) back to IPC 120B", () => {
    expect(map("BNS", "61").matches).toEqual([
      expect.objectContaining({ to: { act: "IPC", section: "120A" } }),
      expect.objectContaining({ to: { act: "IPC", section: "120B" } }),
    ]);
  });
});

describe("map_statute_section: section formatting", () => {
  it.each(["302", " 302", "302 ", "\t302\n", "3 0 2"])(
    "accepts whitespace variant %j",
    (section) => {
      expect(map("IPC", section).matches[0].to).toEqual({
        act: "BNS",
        section: "103(1)",
      });
    },
  );

  it("accepts a spaced sub-section such as '103 (1)'", () => {
    expect(map("BNS", "103 (1)").matches[0].to).toEqual({
      act: "IPC",
      section: "302",
    });
  });

  // Section prefixes and a trailing full stop are stripped before lookup.
  it.each(["302.", "s. 302", "S.302", "Section 302", "u/s 302", "§302", "sec. 302"])(
    "resolves the decorated form %j like 302",
    (section) => {
      const r = map("IPC", section);
      expect(r.found).toBe(true);
      expect(r.matches[0].to).toEqual({ act: "BNS", section: "103(1)" });
    },
  );
});

describe("map_statute_section: act aliases", () => {
  it.each([
    "IPC",
    "ipc",
    " Ipc ",
    "I.P.C.",
    "Indian Penal Code",
    "Indian Penal Code, 1860",
    "IPC 1860",
  ])("accepts %j as the IPC", (act) => {
    expect(map(act, "302").matches[0].to).toEqual({ act: "BNS", section: "103(1)" });
  });

  it.each([
    ["Bharatiya Nyaya Sanhita, 2023", "103", "IPC"],
    ["BNSS", "173", "CrPC"],
    ["Bharatiya Nagarik Suraksha Sanhita", "173", "CrPC"],
    ["Code of Criminal Procedure, 1973", "154", "BNSS"],
    ["Cr.P.C.", "154", "BNSS"],
    ["Evidence Act", "65B", "BSA"],
    ["Indian Evidence Act, 1872", "65B", "BSA"],
    ["IEA", "65B", "BSA"],
    ["Bharatiya Sakshya Adhiniyam, 2023", "63", "IEA"],
    ["bsa", "63", "IEA"],
  ])("accepts %j", (act, section, toAct) => {
    const r = map(act, section);
    expect(r.found).toBe(true);
    expect(r.matches[0].to.act).toBe(toAct);
  });

  it.each(["Penal Code", "Indian Penal", "BNS2", "Criminal Procedure", "Evidence", "NI Act", "CPC"])(
    "rejects unknown alias %j with found:false",
    (act) => {
      const r = map(act, "302");
      expect(r.found).toBe(false);
      expect(r.message).toContain("No mapping found");
    },
  );
});

describe("map_statute_section: invalid input", () => {
  it.each([
    ["empty object", {}],
    ["null", null],
    ["undefined", undefined],
    ["array", ["IPC", "302"]],
    ["string", "IPC 302"],
    ["missing section", { act: "IPC" }],
    ["missing act", { section: "302" }],
    ["empty act", { act: "", section: "302" }],
    ["empty section", { act: "IPC", section: "" }],
    ["null section", { act: "IPC", section: null }],
  ])("%s -> structured error, no throw", (_label, args) => {
    let content = "";
    expect(() => {
      content = mapRaw(args);
    }).not.toThrow();
    const r = JSON.parse(content);
    expect(r.error).toBe("Provide both act and section.");
    expect(r.found).toBeUndefined();
    expectNoInternals(content);
  });

  it("a numeric section is coerced to a string", () => {
    const r = JSON.parse(mapRaw({ act: "IPC", section: 302 }));
    expect(r.matches[0].to).toEqual({ act: "BNS", section: "103(1)" });
  });

  it("whitespace-only act or section is an input error", () => {
    for (const args of [{ act: "   ", section: "302" }, { act: "IPC", section: "   " }]) {
      const r = JSON.parse(mapRaw(args));
      expect(r.error).toBe("Provide both act and section.");
      expect(r.found).toBeUndefined();
    }
  });

  it("ignores extra properties", () => {
    const r = JSON.parse(mapRaw({ act: "IPC", section: "302", extra: 1 }));
    expect(r.found).toBe(true);
  });

  it("rejects over-long inputs as input errors without echoing them", () => {
    for (const args of [
      { act: "IPC", section: "9".repeat(100_000) },
      { act: "x".repeat(100_000), section: "302" },
      { act: "IPC", section: "(".repeat(50_000) },
    ]) {
      const content = mapRaw(args);
      expect(JSON.parse(content).error).toBe("Provide both act and section.");
      expect(content.length).toBeLessThan(200);
    }
    expect(map("IPC", "(".repeat(100)).found).toBe(false);
  });
});

describe("map_statute_section: whole data file is bidirectionally consistent", () => {
  it.each(ROWS.map((r) => [`${r.from.act} ${r.from.section} <-> ${r.to.act} ${r.to.section}`, r] as const))(
    "%s",
    (_label, row) => {
      const fwd = map(row.from.act, row.from.section);
      expect(fwd.found).toBe(true);
      expect(fwd.matches).toContainEqual(
        expect.objectContaining({ from: row.from, to: row.to, subject: row.subject }),
      );
      // Reverse: from the new section, a match leads back to the original.
      const back = map(row.to.act, row.to.section);
      expect(back.found).toBe(true);
      expect(back.matches).toContainEqual(
        expect.objectContaining({ from: row.to, to: row.from }),
      );
      // And the round trip through the tool's own output closes the loop.
      const hop = fwd.matches.find((m: Match) => m.to.section === row.to.section);
      const round = map(hop.to.act, hop.to.section);
      expect(round.matches.some((m: Match) => m.to.act === row.from.act && m.to.section === row.from.section)).toBe(true);
    },
  );

  it("has no two rows that collapse onto the same reverse key", () => {
    const seen = new Map<string, string>();
    for (const r of ROWS) {
      const k = `${r.to.act}|${r.to.section}`;
      expect(seen.get(k), `duplicate target ${k}`).toBeUndefined();
      seen.set(k, `${r.from.act} ${r.from.section}`);
    }
  });

  it("every bare base number of a sub-sectioned target finds that target", () => {
    for (const r of ROWS) {
      for (const side of [r.from, r.to]) {
        const base = side.section.replace(/\(.*$/, "");
        if (base === side.section) continue;
        const res = map(side.act, base);
        expect(sections(res), `${side.act} ${base}`).toContain(`${side.act} ${side.section}`);
        for (const m of res.matches as Match[]) {
          expect(m.from.act).toBe(side.act);
          expect(m.from.section.replace(/\(.*$/, "")).toBe(base);
        }
      }
    }
  });
});

describe("compute_limitation: dates", () => {
  it("clamps a leap day to 28/02 for a 3-year article in a non-leap year", () => {
    expect(limit({ article: "113", start_date: "29/02/2024" }).lastDate).toBe("28/02/2027");
    expect(limit({ article: "113", start_date: "2024-02-29" }).lastDate).toBe("28/02/2027");
  });

  it("keeps 29/02 for a 12-year article landing in a leap year", () => {
    expect(limit({ article: "65", start_date: "29/02/2024" }).lastDate).toBe("29/02/2036");
  });

  it.each([
    ["116(b)", "31/01/2025", "02/03/2025"],
    ["123", "31/12/2024", "30/01/2025"],
    ["116(a)", "31/03/2025", "29/06/2025"],
    ["117", "31/01/2024", "01/03/2024"],
    ["113", "31/05/2022", "31/05/2025"],
    ["136", "31/12/2024", "31/12/2036"],
  ])("article %s from the 31st (%s) -> %s", (article, start, last) => {
    expect(limit({ article, start_date: start }).lastDate).toBe(last);
  });

  it("accepts a start date in the future and computes normally", () => {
    const r = limit({ article: "113", start_date: "01/01/2099" });
    expect(r.lastDate).toBe("01/01/2102");
    expect(r.startDate).toBe("01/01/2099");
  });

  it.each([
    "31/02/2025",
    "29/02/2025",
    "00/01/2025",
    "01/00/2025",
    "32/01/2025",
    "01/13/2025",
    "2025-02-30",
    "2025-13-01",
    "0000-01-01",
    "2022-3-5",
    "15-03-2022",
    "15.03.2022",
    "15/03/22",
    "tomorrow",
    "2022-03-15T00:00:00Z",
  ])("rejects impossible or unsupported date %j as invalid_date", (start_date) => {
    const content = runComputeLimitation({ article: "113", start_date });
    const r = JSON.parse(content);
    expect(r.code).toBe("invalid_date");
    expect(typeof r.error).toBe("string");
    expect(Object.keys(r).sort()).toEqual(["code", "error"]);
    expectNoInternals(content);
  });

  it("accepts single-digit day and month in DD/MM/YYYY and pads the output", () => {
    expect(limit({ article: "113", start_date: "5/3/2022" })).toMatchObject({
      startDate: "05/03/2022",
      lastDate: "05/03/2025",
    });
  });

  it("trims surrounding whitespace on the start date", () => {
    expect(limit({ article: "113", start_date: "  15/03/2022  " }).lastDate).toBe("15/03/2025");
  });

  it("gives identical output for ISO and DD/MM inputs, for every article", () => {
    for (const { article } of LIMITATION_ARTICLES) {
      const iso = limit({ article, start_date: "2023-08-31", closed_days: ["2026-08-31"] });
      const dmy = limit({ article, start_date: "31/08/2023", closed_days: ["31/08/2026"] });
      expect(iso, article).toEqual(dmy);
      expect(iso.lastDate).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
      expect(iso.startDate).toBe("31/08/2023");
    }
  });
});

describe("compute_limitation: closed days", () => {
  it("handles duplicate closed days", () => {
    expect(
      limit({
        article: "113",
        start_date: "15/03/2022",
        closed_days: ["15/03/2025", "15/03/2025", "2025-03-15"],
      }).lastDate,
    ).toBe("16/03/2025");
  });

  it("ignores a closed day equal to the start date", () => {
    const r = limit({ article: "113", start_date: "15/03/2022", closed_days: ["15/03/2022"] });
    expect(r.lastDate).toBe("15/03/2025");
    expect(r.rule).not.toContain("Section 4");
  });

  it("ignores closed days that are not the last day or contiguous with it", () => {
    const r = limit({
      article: "113",
      start_date: "15/03/2022",
      closed_days: ["14/03/2025", "17/03/2025"],
    });
    expect(r.lastDate).toBe("15/03/2025");
  });

  it("extends across consecutive closed days spanning a month end", () => {
    const r = limit({
      article: "116(b)",
      start_date: "01/03/2025",
      closed_days: ["31/03/2025", "2025-04-01"],
    });
    expect(r.lastDate).toBe("02/04/2025");
    expect(r.rule).toContain("31/03/2025");
  });

  it("extends across a year end", () => {
    expect(
      limit({
        article: "116(b)",
        start_date: "01/12/2024",
        closed_days: ["31/12/2024", "01/01/2025"],
      }).lastDate,
    ).toBe("02/01/2025");
  });

  it("accepts an empty closed_days list", () => {
    expect(limit({ article: "113", start_date: "15/03/2022", closed_days: [] }).lastDate).toBe(
      "15/03/2025",
    );
  });

  // Documents current behaviour: one bad closed day fails the whole call.
  it("reports an invalid closed day as invalid_date rather than skipping it", () => {
    const content = runComputeLimitation({
      article: "113",
      start_date: "15/03/2022",
      closed_days: ["15/03/2025", "31/02/2025"],
    });
    const r = JSON.parse(content);
    expect(r.code).toBe("invalid_date");
    expectNoInternals(content);
  });

  it.each([
    ["string", "15/03/2025"],
    ["number array", [20250315]],
    ["null entry", [null]],
    ["object", { 0: "15/03/2025" }],
  ])("rejects closed_days as %s with the validation error", (_label, closed_days) => {
    const r = limit({ article: "113", start_date: "15/03/2022", closed_days });
    expect(r.error).toMatch(/Provide article and start_date/);
    expect(r.code).toBeUndefined();
  });
});

describe("compute_limitation: articles and validation", () => {
  it.each(["113", "Article 113", "article113", "Art. 113", "art 113", " 113 ", "ARTICLE 113"])(
    "accepts article form %j",
    (article) => {
      expect(limit({ article, start_date: "15/03/2022" }).article).toBe("113");
    },
  );

  it.each(["116(a)", "116(A)", "116 (a)", "Article 116(a)"])("accepts sub-article form %j", (article) => {
    expect(limit({ article, start_date: "01/01/2025" }).article).toBe("116(a)");
  });

  it.each(["116", "999", "Section 113", "1130", "11"])(
    "rejects %j as unknown_article and lists every valid article",
    (article) => {
      const content = runComputeLimitation({ article, start_date: "15/03/2022" });
      const r = JSON.parse(content);
      expect(r.code).toBe("unknown_article");
      expect(r.valid_articles).toHaveLength(LIMITATION_ARTICLES.length);
      for (const a of LIMITATION_ARTICLES) {
        expect(r.valid_articles).toContain(`${a.article}: ${a.description}`);
      }
      expectNoInternals(content);
    },
  );

  it("reports the article before the date when both are bad", () => {
    expect(limit({ article: "999", start_date: "31/02/2025" }).code).toBe("unknown_article");
  });

  it.each([
    ["empty object", {}],
    ["null", null],
    ["undefined", undefined],
    ["array", ["113", "15/03/2022"]],
    ["empty article", { article: "", start_date: "15/03/2022" }],
    ["empty start_date", { article: "113", start_date: "" }],
    ["blank start_date", { article: "113", start_date: "   " }],
    ["blank article", { article: "   ", start_date: "15/03/2022" }],
    ["camelCase startDate", { article: "113", startDate: "15/03/2022" }],
  ])("%s -> validation error, no throw", (_label, args) => {
    let content = "";
    expect(() => {
      content = runComputeLimitation(args);
    }).not.toThrow();
    const r = JSON.parse(content);
    expect(r.error).toBe("Provide article and start_date (DD/MM/YYYY or YYYY-MM-DD).");
    expectNoInternals(content);
  });

  it("coerces a numeric article", () => {
    expect(limit({ article: 113, start_date: "15/03/2022" }).article).toBe("113");
  });

  it("rejects over-long strings and oversized closed_days as input errors", () => {
    for (const args of [
      { article: "1".repeat(100_000), start_date: "15/03/2022" },
      { article: "113", start_date: "1".repeat(100_000) },
      { article: "113", start_date: "15/03/2022", closed_days: ["1".repeat(21)] },
      { article: "113", start_date: "15/03/2022", closed_days: Array(367).fill("15/03/2025") },
    ]) {
      const content = runComputeLimitation(args);
      expect(JSON.parse(content).error).toBe(
        "Provide article and start_date (DD/MM/YYYY or YYYY-MM-DD).",
      );
      expect(content.length).toBeLessThan(200);
    }
  });

  it("results are plain JSON that round-trip unchanged", () => {
    const content = runComputeLimitation({
      article: "113",
      start_date: "15/03/2022",
      closed_days: ["15/03/2025"],
    });
    expect(typeof content).toBe("string");
    const r = JSON.parse(content);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
    expect(Object.keys(r).sort()).toEqual(
      ["article", "description", "lastDate", "period", "rule", "startDate"].sort(),
    );
  });
});

describe("INDIA_TOOLS schemas", () => {
  it("declares the required fields the runners validate", () => {
    const byName = Object.fromEntries(INDIA_TOOLS.map((t) => [t.function.name, t.function]));
    expect(byName.map_statute_section.parameters.required).toEqual(["act", "section"]);
    expect(byName.compute_limitation.parameters.required).toEqual(["article", "start_date"]);
    expect(() => JSON.stringify(INDIA_TOOLS)).not.toThrow();
  });

  it("lists every supported article in the compute_limitation description", () => {
    const desc = (
      INDIA_TOOLS[1].function.parameters.properties as unknown as Record<string, { description: string }>
    ).article.description;
    for (const a of LIMITATION_ARTICLES) expect(desc).toContain(a.article);
  });
});
