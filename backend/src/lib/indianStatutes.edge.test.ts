import { describe, expect, it } from "vitest";
import data from "./indianStatutes.data.json";
import { findRepealedSectionRefs, mapSection } from "./indianStatutes";

type Ref = { act: string; section: string };
type Row = { from: Ref; to: Ref; subject: string; note?: string };
const ROWS = (data as { rows: Row[] }).rows;

/** MHA comparative-table pairs. A bare target (e.g. "103") also accepts a sub-section of it ("103(1)"). */
const AUTHORITATIVE: Array<[string, string, string, string]> = [
  ...(
    [
      ["302", "103"], ["307", "109"], ["376", "64"], ["420", "318(4)"], ["498A", "85"],
      ["304B", "80"], ["120B", "61"], ["34", "3(5)"], ["379", "303(2)"], ["406", "316(2)"],
      ["354", "74"], ["306", "108"], ["304", "105"], ["499", "356(1)"], ["500", "356(2)"],
      ["124A", "152"],
    ] as const
  ).map(([f, t]) => ["IPC", f, "BNS", t] as [string, string, string, string]),
  ...(
    [
      ["154", "173"], ["156(3)", "175(3)"], ["161", "180"], ["164", "183"], ["167", "187"],
      ["173", "193"], ["438", "482"], ["439", "483"], ["482", "528"], ["125", "144"],
      ["41A", "35"], ["313", "351"], ["197", "218"], ["200", "223"], ["437", "480"],
      ["374", "415"], ["389", "430"], ["320", "359"],
    ] as const
  ).map(([f, t]) => ["CrPC", f, "BNSS", t] as [string, string, string, string]),
  ...(
    [
      ["65B", "63"], ["24", "22"], ["25", "23"], ["32", "26"], ["45", "39"], ["101", "104"],
      ["114", "119"], ["118", "124"], ["145", "148"], ["154", "157"], ["165", "168"],
    ] as const
  ).map(([f, t]) => ["IEA", f, "BSA", t] as [string, string, string, string]),
];

const sameTarget = (actual: string, expected: string) =>
  actual === expected || (!expected.includes("(") && actual.startsWith(`${expected}(`));

describe("indianStatutes data", () => {
  it("has a non-empty top-level source", () => {
    expect(typeof (data as { source?: unknown }).source).toBe("string");
    expect((data as { source: string }).source.trim().length).toBeGreaterThan(0);
  });

  it("has well-formed rows with valid act pairs", () => {
    const PAIRS: Record<string, string> = { IPC: "BNS", CrPC: "BNSS", IEA: "BSA" };
    const SECTION = /^\d+[A-Z]*(\([0-9a-z]+\))*$/;
    expect(ROWS.length).toBeGreaterThan(0);
    for (const r of ROWS) {
      expect(Object.keys(PAIRS)).toContain(r.from.act);
      expect(r.to.act).toBe(PAIRS[r.from.act]);
      expect(r.from.section).toMatch(SECTION);
      expect(r.to.section).toMatch(SECTION);
      expect(typeof r.subject).toBe("string");
      expect(r.subject.trim()).not.toBe("");
      if (r.note !== undefined) expect(typeof r.note).toBe("string");
    }
  });

  it("has unique from-keys and unique to-keys (reverse lookup is unambiguous)", () => {
    const from = ROWS.map((r) => `${r.from.act}|${r.from.section}`);
    const to = ROWS.map((r) => `${r.to.act}|${r.to.section}`);
    expect(new Set(from).size).toBe(from.length);
    expect(new Set(to).size).toBe(to.length);
  });

  it.each(AUTHORITATIVE)("%s %s maps to %s %s when the row exists", (fa, fs, ta, ts) => {
    const row = ROWS.find((r) => r.from.act === fa && r.from.section === fs);
    if (!row) return;
    expect(row.to.act).toBe(ta);
    expect(sameTarget(row.to.section, ts), `${fa} ${fs} -> ${row.to.section}, expected ${ts}`).toBe(true);
  });
});

describe("mapSection edge cases", () => {
  it("accepts full act names, years, dots, case and spacing", () => {
    expect(mapSection("Indian Penal Code, 1860", "302")?.to.act).toBe("BNS");
    expect(mapSection("  indian   penal code ", "302")?.to.act).toBe("BNS");
    expect(mapSection("I.P.C.", "302")?.to.act).toBe("BNS");
    expect(mapSection("Code of Criminal Procedure, 1973", "438")?.to).toEqual({ act: "BNSS", section: "482" });
    expect(mapSection("CODE OF CRIMINAL PROCEDURE", "438")?.to.section).toBe("482");
    expect(mapSection("Cr.P.C.", "438")?.to.section).toBe("482");
    expect(mapSection("Indian Evidence Act, 1872", "65B")?.to).toEqual({ act: "BSA", section: "63" });
    expect(mapSection("indian evidence act", "65b")?.to.section).toBe("63");
  });

  it("normalizes sections: spaces, lower-case letters, inner parens", () => {
    expect(mapSection("CrPC", "156 (3)")?.to.section).toBe("175(3)");
    expect(mapSection("CrPC", " 156( 3 ) ")?.to.section).toBe("175(3)");
    expect(mapSection("IPC", "498a")?.to.section).toBe("85");
    expect(mapSection("IPC", " 302 ")?.from).toEqual({ act: "IPC", section: "302" });
  });

  it("maps backwards for all three new codes, with from = the asked section", () => {
    expect(mapSection("BNS", "318(4)")).toMatchObject({
      from: { act: "BNS", section: "318(4)" },
      to: { act: "IPC", section: "420" },
    });
    expect(mapSection("Bharatiya Nagarik Suraksha Sanhita, 2023", "482")?.to).toEqual({ act: "CrPC", section: "438" });
    expect(mapSection("bnss", "175 (3)")?.to).toEqual({ act: "CrPC", section: "156(3)" });
    expect(mapSection("Bharatiya Sakshya Adhiniyam", "63")?.to).toEqual({ act: "IEA", section: "65B" });
  });

  it("round-trips every row forward and back", () => {
    for (const r of ROWS) {
      expect(mapSection(r.from.act, r.from.section)?.to).toEqual(r.to);
      expect(mapSection(r.to.act, r.to.section)?.to).toEqual(r.from);
    }
  });

  it("lowercases letters inside parentheses and uppercases the base suffix", () => {
    expect(mapSection("BNS", "125(A)")?.to).toEqual({ act: "IPC", section: "337" });
    expect(mapSection("BNS", "137(1)(B)")?.to).toEqual({ act: "IPC", section: "361" });
    expect(mapSection("CrPC", "436a")?.to).toEqual({ act: "BNSS", section: "479" });
    expect(mapSection("BNS", "125(C)")).toBeNull();
  });

  it("keeps acts apart when the same section number exists in two acts", () => {
    expect(mapSection("IPC", "354")?.to).toEqual({ act: "BNS", section: "74" });
    expect(mapSection("CrPC", "354")?.to).toEqual({ act: "BNSS", section: "393" });
    expect(mapSection("CrPC", "302")).toBeNull();
  });

  it("returns null for unknown, empty or wrong-direction input", () => {
    expect(mapSection("", "302")).toBeNull();
    expect(mapSection("IPC", "")).toBeNull();
    expect(mapSection("IPC", "abc")).toBeNull();
    expect(mapSection("Penal Code", "302")).toBeNull();
    expect(mapSection("CPC", "9")).toBeNull();
    expect(mapSection("IPC", "156(3)")).toBeNull();
  });
});

describe("findRepealedSectionRefs edge cases", () => {
  it("returns [] for empty and plain text", () => {
    expect(findRepealedSectionRefs("")).toEqual([]);
    expect(findRepealedSectionRefs("   \n ")).toEqual([]);
    expect(findRepealedSectionRefs("No statute is cited here.")).toEqual([]);
  });

  it("finds each AC style with the exact raw text", () => {
    expect(findRepealedSectionRefs("Section 420 IPC")[0]).toMatchObject({ raw: "Section 420 IPC", act: "IPC", section: "420" });
    expect(findRepealedSectionRefs("u/s 302 I.P.C.")[0]).toMatchObject({ act: "IPC", section: "302" });
    expect(findRepealedSectionRefs("S. 438 Cr.P.C.")[0]).toMatchObject({ act: "CrPC", section: "438" });
    expect(findRepealedSectionRefs("Section 65B of the Evidence Act")[0]).toMatchObject({
      raw: "Section 65B of the Evidence Act",
      act: "IEA",
      section: "65B",
    });
  });

  it("handles prose, lower case, full names, years and sub-sections", () => {
    const text =
      "The FIR was registered u/s 498a ipc.\nAn application under Section 156(3) of the Code of Criminal Procedure, 1973 " +
      "was moved; Sec. 161 Cr.P.C. statements and section 302 of the Indian Penal Code, 1860, and S. 65B Indian Evidence Act.";
    const refs = findRepealedSectionRefs(text);
    expect(refs.map((r) => [r.act, r.section, r.mapped?.to.section ?? null])).toEqual([
      ["IPC", "498A", "85"],
      ["CrPC", "156(3)", "175(3)"],
      ["CrPC", "161", "180"],
      ["IPC", "302", "103(1)"],
      ["IEA", "65B", "63"],
    ]);
    for (const r of refs) expect(text).toContain(r.raw);
  });

  it("returns mapped null for sections without a row", () => {
    const [r] = findRepealedSectionRefs("Section 9999 IPC");
    expect(r).toMatchObject({ act: "IPC", section: "9999", mapped: null });
  });

  it("ignores references to the new codes and act-like words", () => {
    expect(findRepealedSectionRefs("Section 318(4) BNS and Section 482 BNSS and Section 63 BSA")).toEqual([]);
    expect(findRepealedSectionRefs("Section 420 IPCX")).toEqual([]);
  });

  it("is not reset by a previous call (global regex state)", () => {
    expect(findRepealedSectionRefs("Section 420 IPC")).toHaveLength(1);
    expect(findRepealedSectionRefs("Section 420 IPC")).toHaveLength(1);
  });

  it("stays fast on a long input", () => {
    const text = "Section 420 IPC and u/s ".repeat(5_000) + "S. ".repeat(20_000);
    const t0 = performance.now();
    findRepealedSectionRefs(text);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
