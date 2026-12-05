import { describe, expect, it } from "vitest";
import { findRepealedSectionRefs, mapSection } from "./indianStatutes";

describe("mapSection", () => {
  it("maps forward with flexible act names", () => {
    expect(mapSection("Indian Penal Code", "420")?.to).toEqual({ act: "BNS", section: "318(4)" });
    expect(mapSection("cr p c", "156 (3)")?.to).toEqual({ act: "BNSS", section: "175(3)" });
    expect(mapSection("Indian Evidence Act", "65b")?.to).toEqual({ act: "BSA", section: "63" });
    expect(mapSection("IPC", "124A")?.note).toMatch(/sedition/i);
  });

  it("maps backward and returns null for unknown", () => {
    const r = mapSection("BNS", "318(4)");
    expect(r?.to).toEqual({ act: "IPC", section: "420" });
    expect(mapSection("IPC", "99999")).toBeNull();
    expect(mapSection("Nope Act", "1")).toBeNull();
  });
});

describe("findRepealedSectionRefs", () => {
  it("finds common citation styles", () => {
    const refs = findRepealedSectionRefs(
      "Section 420 IPC; u/s 302 I.P.C.; S. 438 Cr.P.C.; Section 65B of the Evidence Act.",
    );
    expect(refs.map((r) => [r.act, r.section, r.mapped?.to.section])).toEqual([
      ["IPC", "420", "318(4)"],
      ["IPC", "302", "103(1)"],
      ["CrPC", "438", "482"],
      ["IEA", "65B", "63"],
    ]);
  });
});
