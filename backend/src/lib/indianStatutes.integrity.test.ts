import { describe, expect, it } from "vitest";
import data from "./indianStatutes.data.json";
import { mapSection, type StatuteMapping } from "./indianStatutes";

const ROWS = (data as { rows: StatuteMapping[] }).rows;
const PAIRS: Record<string, string> = { IPC: "BNS", CrPC: "BNSS", IEA: "BSA" };
const ACT_ORDER = ["IPC", "CrPC", "IEA"];

/** "376AB" -> [376, "AB"]; "156(3)" -> [156, "(3)"]. */
function sectionKey(section: string): [number, string] {
  const m = /^(\d+)(.*)$/.exec(section);
  return m ? [Number(m[1]), m[2]] : [Number.NaN, section];
}

describe("indianStatutes data integrity (all rows)", () => {
  it("holds exactly 253 rows", () => {
    expect(ROWS).toHaveLength(253);
  });

  it("pairs every from.act with its successor act", () => {
    for (const r of ROWS) {
      expect(Object.keys(PAIRS), JSON.stringify(r)).toContain(r.from.act);
      expect(r.to.act, JSON.stringify(r)).toBe(PAIRS[r.from.act]);
    }
  });

  it("has non-empty, trimmed sections and non-empty subjects", () => {
    for (const r of ROWS) {
      for (const s of [r.from.section, r.to.section]) {
        expect(typeof s, JSON.stringify(r)).toBe("string");
        expect(s.length, JSON.stringify(r)).toBeGreaterThan(0);
        expect(s, JSON.stringify(r)).toBe(s.trim());
        expect(s, JSON.stringify(r)).not.toMatch(/\s/);
      }
      expect(typeof r.subject, JSON.stringify(r)).toBe("string");
      expect(r.subject.trim().length, JSON.stringify(r)).toBeGreaterThan(0);
      expect(r.subject, JSON.stringify(r)).toBe(r.subject.trim());
    }
  });

  it("has no duplicate from keys and no duplicate to keys", () => {
    const from = ROWS.map((r) => `${r.from.act}|${r.from.section}`);
    const to = ROWS.map((r) => `${r.to.act}|${r.to.section}`);
    expect(new Set(from).size).toBe(from.length);
    expect(new Set(to).size).toBe(to.length);
  });

  it("groups rows by act (IPC, then CrPC, then IEA) with each act in one block", () => {
    const blocks = ROWS.map((r) => r.from.act).filter(
      (a, i, arr) => i === 0 || arr[i - 1] !== a,
    );
    expect(blocks).toEqual(ACT_ORDER);
  });

  it("orders rows by from section inside each act", () => {
    for (let i = 1; i < ROWS.length; i++) {
      const a = ROWS[i - 1];
      const b = ROWS[i];
      if (a.from.act !== b.from.act) continue;
      const [na, ra] = sectionKey(a.from.section);
      const [nb, rb] = sectionKey(b.from.section);
      const ordered = na < nb || (na === nb && ra < rb);
      expect(ordered, `${a.from.act} ${a.from.section} before ${b.from.section}`).toBe(true);
    }
  });

  it.each([
    ["IPC", "377"],
    ["IPC", "143"],
    ["IPC", "390"],
  ])("keeps %s %s absent from the data and unmapped", (act, section) => {
    expect(ROWS.some((r) => r.from.act === act && r.from.section === section)).toBe(false);
    expect(mapSection(act, section)).toBeNull();
  });
});

describe("indianStatutes spot checks of new and existing rows", () => {
  it.each([
    ["IPC", "420", "BNS", "318(4)"],
    ["IPC", "504", "BNS", "352"],
    ["CrPC", "436A", "BNSS", "479"],
    ["CrPC", "354", "BNSS", "393"],
    ["IEA", "65B", "BSA", "63"],
    ["IEA", "126", "BSA", "132"],
  ])("maps %s %s to %s %s and back", (fa, fs, ta, ts) => {
    expect(mapSection(fa, fs)?.to).toEqual({ act: ta, section: ts });
    expect(mapSection(ta, ts)?.to).toEqual({ act: fa, section: fs });
  });

  it("no longer maps anything to BNSS 392 from CrPC 354", () => {
    expect(mapSection("BNSS", "392")?.to).not.toEqual({ act: "CrPC", section: "354" });
  });
});
