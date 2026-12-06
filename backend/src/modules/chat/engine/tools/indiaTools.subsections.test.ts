import { describe, expect, it } from "vitest";
import { runMapStatuteSection } from "./indiaTools";

type Ref = { act: string; section: string };
type Match = { from: Ref; to: Ref; subject: string; note?: string };
type Result = { found: boolean; matches?: Match[]; message?: string };

const map = (act: string, section: string): Result =>
  JSON.parse(runMapStatuteSection({ act, section }));
/** "from.section" of each match, in the order the tool returned them. */
const fromSections = (r: Result) => (r.matches ?? []).map((m) => m.from.section);

function expectNoDuplicates(r: Result) {
  const keys = (r.matches ?? []).map(
    (m) => `${m.from.act}|${m.from.section}|${m.to.act}|${m.to.section}`,
  );
  expect(new Set(keys).size).toBe(keys.length);
}

describe("map_statute_section: exact row plus sub-sections", () => {
  it("returns BNS 125 first, then 125(a) and 125(b), without duplicates", () => {
    const r = map("BNS", "125");
    expect(r.found).toBe(true);
    expect(fromSections(r)).toEqual(["125", "125(a)", "125(b)"]);
    expect(r.matches?.map((m) => m.to)).toEqual([
      { act: "IPC", section: "336" },
      { act: "IPC", section: "337" },
      { act: "IPC", section: "338" },
    ]);
    expectNoDuplicates(r);
  });

  it("returns only the exact row for a sub-section query such as 125(a)", () => {
    const r = map("BNS", "125(a)");
    expect(r.matches).toEqual([
      expect.objectContaining({
        from: { act: "BNS", section: "125(a)" },
        to: { act: "IPC", section: "337" },
      }),
    ]);
  });

  it("does not let BNS 12 pull in BNS 125, 125(a) or 126(1) by prefix", () => {
    const r = map("BNS", "12");
    expect(r.found).toBe(false);
    expect(JSON.stringify(r)).not.toContain("125");
  });

  it("does not let BNS 12 pull in rows by prefix even with a Section prefix", () => {
    expect(map("BNS", "Section 12").found).toBe(false);
  });

  it("returns only IPC 376 for a bare 376, not 376A, 376AB, 376B or 376D", () => {
    const r = map("IPC", "376");
    expect(fromSections(r)).toEqual(["376"]);
    expect(r.matches?.[0].to).toEqual({ act: "BNS", section: "64" });
  });

  it.each([
    ["376A", "66"],
    ["376AB", "65(2)"],
    ["376B", "67"],
    ["376D", "70(1)"],
  ])("returns only the exact row for IPC %s", (section, to) => {
    const r = map("IPC", section);
    expect(r.matches).toEqual([
      expect.objectContaining({
        from: { act: "IPC", section },
        to: { act: "BNS", section: to },
      }),
    ]);
  });

  it("returns exactly one row for a bare section with an exact row and no sub-sections", () => {
    const r = map("IPC", "504");
    expect(r.matches).toHaveLength(1);
    expect(r.matches?.[0].to).toEqual({ act: "BNS", section: "352" });
  });
});

describe("map_statute_section: sub-section fallback without an exact row", () => {
  it("keeps the fallback for BNS 137 (137(1)(b) and 137(2)) and stays inside BNS", () => {
    const r = map("BNS", "137");
    expect(r.found).toBe(true);
    expect([...fromSections(r)].sort()).toEqual(["137(1)(b)", "137(2)"]);
    for (const m of r.matches ?? []) expect(m.from.act).toBe("BNS");
    // BSA 137 <- IEA 132 is another act and must not leak in.
    expect(JSON.stringify(r)).not.toContain("IEA");
    expectNoDuplicates(r);
  });

  it("falls back from a bare CrPC 156 to CrPC 156(3)", () => {
    const r = map("CrPC", "156");
    expect(r.matches).toEqual([
      expect.objectContaining({
        from: { act: "CrPC", section: "156(3)" },
        to: { act: "BNSS", section: "175(3)" },
      }),
    ]);
  });

  it("falls back from a bare BNSS 175 to BNSS 175(3), reverse direction", () => {
    const r = map("BNSS", "175");
    expect(r.matches).toEqual([
      expect.objectContaining({
        from: { act: "BNSS", section: "175(3)" },
        to: { act: "CrPC", section: "156(3)" },
      }),
    ]);
  });

  it("does not fall back when the query already names a sub-section that has no row", () => {
    expect(map("BNS", "125(c)").found).toBe(false);
    expect(map("BNS", "137(1)").found).toBe(false);
  });
});

describe("map_statute_section: input forms", () => {
  it.each([" 125 ", "s. 125", "S.125", "Section 125", "section 125", "Sec. 125", "u/s 125", "125."])(
    "treats %j like a bare BNS 125",
    (input) => {
      expect(fromSections(map("BNS", input))).toEqual(["125", "125(a)", "125(b)"]);
    },
  );

  it.each(["Section 125(a)", " 125(a) ", "s. 125(a)", "125 (a)"])(
    "treats %j like the exact sub-section BNS 125(a)",
    (input) => {
      expect(fromSections(map("BNS", input))).toEqual(["125(a)"]);
    },
  );

  it("accepts a padded act name", () => {
    expect(fromSections(map("  BNS  ", "125"))).toEqual(["125", "125(a)", "125(b)"]);
  });
});

describe("map_statute_section: reverse direction and spot checks", () => {
  it.each([
    ["IPC", "420", "BNS", "318(4)"],
    ["IPC", "504", "BNS", "352"],
    ["CrPC", "436A", "BNSS", "479"],
    ["CrPC", "354", "BNSS", "393"],
    ["IEA", "65B", "BSA", "63"],
    ["IEA", "126", "BSA", "132"],
  ])("maps %s %s to %s %s and back", (fa, fs, ta, ts) => {
    const fwd = map(fa, fs);
    expect(fwd.matches?.[0]).toEqual(
      expect.objectContaining({ from: { act: fa, section: fs }, to: { act: ta, section: ts } }),
    );
    const back = map(ta, ts);
    expect(back.matches?.[0]).toEqual(
      expect.objectContaining({ from: { act: ta, section: ts }, to: { act: fa, section: fs } }),
    );
    expect(back.matches?.[0].subject).toBe(fwd.matches?.[0].subject);
  });

  it("maps a lowercase lettered section (436a) to the same row as 436A", () => {
    expect(map("CrPC", "436a").matches?.[0].to).toEqual({ act: "BNSS", section: "479" });
  });

  it("does not map CrPC 354 to BNSS 392", () => {
    expect(JSON.stringify(map("CrPC", "354"))).not.toContain('"392"');
  });
});

describe("map_statute_section: unmapped sections", () => {
  it.each(["377", "143", "390"])("returns found:false for IPC %s", (section) => {
    const r = map("IPC", section);
    expect(r.found).toBe(false);
    expect(r.matches).toBeUndefined();
    expect(r.message).toMatch(/unverified/);
  });

  it("returns found:false for an unknown act", () => {
    expect(map("XYZ", "125").found).toBe(false);
  });
});
