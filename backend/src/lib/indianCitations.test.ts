import { describe, expect, it } from "vitest";
import { normalizeIndianCitation, parseIndianCitations } from "./indianCitations";

const norm = (s: string) => parseIndianCitations(s).map(normalizeIndianCitation);

describe("parseIndianCitations", () => {
  it("recognises the supported formats", () => {
    expect(norm("(2017) 10 SCC 1")).toEqual(["(2017) 10 SCC 1"]);
    expect(norm("2023 SCC OnLine SC 123")).toEqual(["2023 SCC OnLine SC 123"]);
    expect(norm("2021 SCC OnLine Del 456")).toEqual(["2021 SCC OnLine Del 456"]);
    expect(norm("AIR 1973 SC 1461")).toEqual(["AIR 1973 SC 1461"]);
    expect(norm("(1950) SCR 88")).toEqual(["(1950) SCR 88"]);
    expect(norm("[1973] Supp. 1 SCR 1")).toEqual(["[1973] Supp. 1 SCR 1"]);
    expect(norm("[1950] 1 SCR 88")).toEqual(["[1950] 1 SCR 88"]);
    expect(norm("1995 Cri LJ 1234")).toEqual(["1995 Cri LJ 1234"]);
    expect(norm("1995 CriLJ 1234")).toEqual(["1995 Cri LJ 1234"]);
    expect(norm("2023 INSC 123")).toEqual(["2023 INSC 123"]);
    expect(norm("2024:DHC:1234")).toEqual(["2024:DHC:1234"]);
    expect(norm("2024:BHC-AS:123")).toEqual(["2024:BHC-AS:123"]);
  });

  it("dedupes, keeps first index, and ignores noise", () => {
    const text = "See AIR 1973 SC 1461 and again AIR 1973 SC 1461; Section 10 SCC at 12:30:45 on 2024:12:31";
    const out = parseIndianCitations(text);
    expect(out).toHaveLength(1);
    expect(out[0].index).toBe(4);
    expect(parseIndianCitations("  ")).toEqual([]);
    expect(parseIndianCitations("(1500) 10 SCC 1")).toEqual([]);
  });
});

describe("written variants advocates use", () => {
  it.each([
    ["2017 (10) SCC 1", "(2017) 10 SCC 1"],
    ["[2017] 10 SCC 1", "(2017) 10 SCC 1"],
    ["(2017) 10 S.C.C. 1", "(2017) 10 SCC 1"],
    ["(2017) 10 S. C. C. 1", "(2017) 10 SCC 1"],
    ["A.I.R. 1973 S.C. 1461", "AIR 1973 SC 1461"],
    ["AIR 1973 S.C. 1461", "AIR 1973 SC 1461"],
    ["A.I.R 1973 SC 1461", "AIR 1973 SC 1461"],
    ["(1950) S.C.R. 88", "(1950) SCR 88"],
    ["[1973] Supp. S.C.R. 1", "[1973] Supp. SCR 1"],
    ["2010 Cri. L.J. 1234", "2010 Cri LJ 1234"],
    ["2010 Cri.LJ 1234", "2010 Cri LJ 1234"],
  ])("reads %s as %s", (written, canonical) => {
    expect(norm(written)).toEqual([canonical]);
  });

  it("dedupes variants of one citation", () => {
    expect(norm("(2017) 10 SCC 1; 2017 (10) SCC 1 and [2017] 10 S.C.C. 1")).toEqual([
      "(2017) 10 SCC 1",
    ]);
  });
});
