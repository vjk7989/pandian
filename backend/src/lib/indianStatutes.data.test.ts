import { describe, expect, it } from "vitest";
import data from "./indianStatutes.data.json";
import { mapSection } from "./indianStatutes";

describe("indianStatutes data", () => {
  it("maps representative extended rows", () => {
    expect(mapSection("IPC", "279")?.to).toEqual({ act: "BNS", section: "281" });
    expect(mapSection("CrPC", "354")?.to).toEqual({ act: "BNSS", section: "393" });
    expect(mapSection("IEA", "113B")?.to).toEqual({ act: "BSA", section: "118" });
  });

  it("has no duplicate from keys", () => {
    const keys = data.rows.map((r) => `${r.from.act}|${r.from.section}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
