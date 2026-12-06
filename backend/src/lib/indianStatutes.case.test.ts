import { describe, expect, it } from "vitest";
import data from "./indianStatutes.data.json";
import { findRepealedSectionRefs, mapSection } from "./indianStatutes";

type Ref = { act: string; section: string };
type Row = { from: Ref; to: Ref; subject: string; note?: string };
const ROWS = (data as { rows: Row[] }).rows;

/** Uppercases every letter inside parentheses: "137(1)(b)" -> "137(1)(B)". */
const upperParens = (s: string) => s.replace(/\([^)]*\)/g, (g) => g.toUpperCase());

describe("mapSection: case of sub-section letters", () => {
  it.each([
    ["125(A)", "125(a)", "337"],
    ["125(a)", "125(a)", "337"],
    ["125 (A)", "125(a)", "337"],
    ["125 ( A )", "125(a)", "337"],
    ["125(B)", "125(b)", "338"],
    ["125(b)", "125(b)", "338"],
  ])("BNS %s (= %s) maps back to IPC %s (new -> old)", (section, canonical, ipc) => {
    const r = mapSection("BNS", section);
    expect(r?.from).toEqual({ act: "BNS", section: canonical });
    expect(r?.to).toEqual({ act: "IPC", section: ipc });
  });

  it("treats a mixed-case chain the same as the lowercase one", () => {
    const upper = mapSection("BNS", "137(1)(B)");
    const lower = mapSection("BNS", "137(1)(b)");
    expect(lower?.to).toEqual({ act: "IPC", section: "361" });
    expect(upper).toEqual(lower);
    expect(mapSection("BNS", "137 (1) (B)")).toEqual(lower);
  });

  it("returns the data's own lowercase spelling in `from`, not the caller's", () => {
    expect(mapSection("BNS", "137(1)(B)")?.from).toEqual({ act: "BNS", section: "137(1)(b)" });
  });

  it("maps the old section forward to the lowercase lettered sub-section (old -> new)", () => {
    expect(mapSection("IPC", "337")?.to).toEqual({ act: "BNS", section: "125(a)" });
    expect(mapSection("IPC", "338")?.to).toEqual({ act: "BNS", section: "125(b)" });
    expect(mapSection("IPC", "361")?.to).toEqual({ act: "BNS", section: "137(1)(b)" });
  });

  it("reaches every row in both directions when letters inside parentheses are uppercased", () => {
    for (const row of ROWS) {
      expect(mapSection(row.from.act, upperParens(row.from.section))?.to).toEqual(row.to);
      expect(mapSection(row.to.act, upperParens(row.to.section))?.to).toEqual(row.from);
    }
  });

  it("keeps the base-section suffix uppercase in both directions", () => {
    expect(mapSection("CrPC", "436a")?.to).toEqual({ act: "BNSS", section: "479" });
    expect(mapSection("CrPC", "436A")?.to).toEqual({ act: "BNSS", section: "479" });
    expect(mapSection("IPC", "376ab")?.to).toEqual({ act: "BNS", section: "65(2)" });
    expect(mapSection("IPC", "376AB")?.to).toEqual({ act: "BNS", section: "65(2)" });
    expect(mapSection("BNS", "65(2)")?.to).toEqual({ act: "IPC", section: "376AB" });
  });

  it("matches a mixed-case base suffix (376Ab) like 376AB", () => {
    expect(mapSection("IPC", "376Ab")?.to).toEqual({ act: "BNS", section: "65(2)" });
    expect(mapSection("IPC", "376aB")?.to).toEqual({ act: "BNS", section: "65(2)" });
  });

  it("uppercases a lowercase base suffix and keeps the parenthesised part (no data row has both shapes)", () => {
    // The ref finder exposes the normalized section, so the combined shape is observable.
    const [ref] = findRepealedSectionRefs("under Section 436a(1) of CrPC");
    expect(ref?.section).toBe("436A(1)");
    expect(ref?.mapped).toBeNull();
    expect(mapSection("CrPC", "436a(1)")).toBeNull();
  });

  it.each(["125(C)", "125(c)", "125(Z)", "137(1)(C)", "137(1)(A)"])(
    "still misses BNS %s, which is not in the data",
    (section) => {
      expect(mapSection("BNS", section)).toBeNull();
    },
  );

  it.each(["125(a", "125(A", "125()", "125( )", "125)(", "(a)", "()"])(
    "returns null without throwing for malformed BNS %j",
    (section) => {
      expect(() => mapSection("BNS", section)).not.toThrow();
      expect(mapSection("BNS", section)).toBeNull();
    },
  );

  it("treats roman-numeral sub-clauses case-insensitively (none are in the data, so both miss)", () => {
    expect(ROWS.some((r) => /\([ivxl]+\)/i.test(r.from.section + r.to.section))).toBe(false);
    expect(mapSection("BNS", "125(iv)")).toBeNull();
    expect(mapSection("BNS", "125(IV)")).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(mapSection("BNS", "")).toBeNull();
    expect(mapSection("BNS", "   ")).toBeNull();
  });
});

describe("indianStatutes data: case invariants the normalization relies on", () => {
  it("spells every letter inside parentheses in lowercase", () => {
    for (const row of ROWS) {
      for (const side of [row.from, row.to]) {
        for (const group of side.section.match(/\([^)]*\)/g) ?? []) {
          expect(group, `${side.act} ${side.section}`).toBe(group.toLowerCase());
        }
      }
    }
  });

  it("spells every base-section suffix in uppercase", () => {
    for (const row of ROWS) {
      for (const side of [row.from, row.to]) {
        expect(side.section, `${side.act} ${side.section}`).not.toMatch(/^\d+[a-z]/);
      }
    }
  });

  it("has no two sections in one act that differ only by case", () => {
    const seen = new Map<string, string>();
    for (const row of ROWS) {
      for (const side of [row.from, row.to]) {
        const k = `${side.act}|${side.section.toLowerCase()}`;
        const prior = seen.get(k);
        if (prior !== undefined) expect(prior).toBe(side.section);
        seen.set(k, side.section);
      }
    }
  });
});
