import { describe, expect, it } from "vitest";
import { runMapStatuteSection } from "./indiaTools";

type Ref = { act: string; section: string };
type Match = { from: Ref; to: Ref; subject: string; note?: string };

const map = (act: string, section: string) =>
  JSON.parse(runMapStatuteSection({ act, section }));
const pairs = (r: { matches?: Match[] }) =>
  (r.matches ?? []).map((m) => `${m.from.act} ${m.from.section} -> ${m.to.act} ${m.to.section}`).sort();

describe("map_statute_section: case of sub-section letters", () => {
  it.each([
    ["125(A)"],
    ["125 (A)"],
    ["Section 125(A)"],
    ["section 125 (A)"],
    ["S. 125(A)"],
    ["u/s 125(A)"],
    ["125(A)."],
  ])("BNS %j returns exactly BNS 125(a) -> IPC 337", (section) => {
    const r = map("BNS", section);
    expect(r.found).toBe(true);
    expect(pairs(r)).toEqual(["BNS 125(a) -> IPC 337"]);
  });

  it("maps BNS 125(B) back to IPC 338 (uppercase in a reverse lookup)", () => {
    expect(pairs(map("BNS", "125(B)"))).toEqual(["BNS 125(b) -> IPC 338"]);
  });

  it("returns the same result for 137(1)(B) and 137(1)(b)", () => {
    const upper = map("BNS", "137(1)(B)");
    const lower = map("BNS", "137(1)(b)");
    expect(pairs(lower)).toEqual(["BNS 137(1)(b) -> IPC 361"]);
    expect(upper).toEqual(lower);
    expect(map("BNS", "Section 137 (1) (B)")).toEqual(lower);
  });

  it("maps old -> new to the lowercase lettered sub-section", () => {
    expect(pairs(map("IPC", "337"))).toEqual(["IPC 337 -> BNS 125(a)"]);
    expect(pairs(map("IPC", "338"))).toEqual(["IPC 338 -> BNS 125(b)"]);
    expect(pairs(map("IPC", "361"))).toEqual(["IPC 361 -> BNS 137(1)(b)"]);
  });

  it("keeps the bare-section path: BNS 125 returns 125, 125(a) and 125(b)", () => {
    expect(pairs(map("BNS", "125"))).toEqual([
      "BNS 125 -> IPC 336",
      "BNS 125(a) -> IPC 337",
      "BNS 125(b) -> IPC 338",
    ]);
    expect(pairs(map("BNS", "Section 125"))).toEqual(pairs(map("BNS", "125")));
  });

  it.each([
    ["CrPC", "436a", "CrPC 436A -> BNSS 479"],
    ["CrPC", "436A", "CrPC 436A -> BNSS 479"],
    ["IPC", "376ab", "IPC 376AB -> BNS 65(2)"],
    ["IPC", "376AB", "IPC 376AB -> BNS 65(2)"],
    ["IPC", "376Ab", "IPC 376AB -> BNS 65(2)"],
  ])("keeps the base suffix: %s %s", (act, section, expected) => {
    expect(pairs(map(act, section))).toEqual([expected]);
  });

  it.each(["125(C)", "125(c)", "137(1)(C)", "125(IV)", "125(iv)"])(
    "reports BNS %s as not found instead of guessing",
    (section) => {
      const r = map("BNS", section);
      expect(r.found).toBe(false);
      expect(r.message).toMatch(/unverified/);
    },
  );

  it.each(["125(a", "125(A", "125()", "125( )", "Section 125("])(
    "returns found:false without throwing for malformed BNS %j",
    (section) => {
      expect(() => runMapStatuteSection({ act: "BNS", section })).not.toThrow();
      const r = map("BNS", section);
      expect(r.found).toBe(false);
      expect(r.matches).toBeUndefined();
    },
  );

  it.each([[""], ["   "]])("rejects an empty section %j with the argument error", (section) => {
    expect(map("BNS", section)).toEqual({ error: "Provide both act and section." });
  });
});
