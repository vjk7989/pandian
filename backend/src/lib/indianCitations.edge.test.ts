import { describe, expect, it } from "vitest";
import { normalizeIndianCitation, parseIndianCitations } from "./indianCitations";

const norm = (s: string) => parseIndianCitations(s).map(normalizeIndianCitation);

describe("parseIndianCitations edge cases", () => {
  it("returns [] for empty, whitespace-only and nullish input", () => {
    expect(parseIndianCitations("")).toEqual([]);
    expect(parseIndianCitations(" \n\t  ")).toEqual([]);
    expect(parseIndianCitations(null as unknown as string)).toEqual([]);
    expect(parseIndianCitations(undefined as unknown as string)).toEqual([]);
  });

  it("extracts the structured fields for each reporter", () => {
    expect(parseIndianCitations("(2017) 10 SCC 1")[0]).toMatchObject({
      reporter: "SCC",
      year: 2017,
      volume: "10",
      page: "1",
      index: 0,
    });
    expect(parseIndianCitations("2021 SCC OnLine Del 456")[0]).toMatchObject({
      reporter: "SCC OnLine",
      year: 2021,
      court: "Del",
      number: "456",
    });
    expect(parseIndianCitations("AIR 1973 SC 1461")[0]).toMatchObject({
      reporter: "AIR",
      year: 1973,
      court: "SC",
      page: "1461",
    });
    expect(parseIndianCitations("[1973] Supp. 1 SCR 1")[0]).toMatchObject({
      reporter: "SCR",
      year: 1973,
      volume: "Supp. 1",
      page: "1",
    });
    expect(parseIndianCitations("(1950) SCR 88")[0].volume).toBeUndefined();
    expect(parseIndianCitations("1995 CriLJ 1234")[0]).toMatchObject({
      reporter: "Cri LJ",
      year: 1995,
      page: "1234",
    });
    expect(parseIndianCitations("2023 INSC 123")[0]).toMatchObject({
      reporter: "INSC",
      year: 2023,
      number: "123",
    });
    expect(parseIndianCitations("2024:BHC-AS:123")[0]).toMatchObject({
      reporter: "HC Neutral",
      year: 2024,
      court: "BHC-AS",
      number: "123",
    });
  });

  it("finds every citation in a parallel-citation string, in order", () => {
    expect(norm("(2017) 10 SCC 1 : AIR 2017 SC 4161")).toEqual([
      "(2017) 10 SCC 1",
      "AIR 2017 SC 4161",
    ]);
    expect(norm("(2017) 10 SCC 1 : AIR 2017 SC 4161 : 2017 Cri LJ 4801 : 2017 INSC 800")).toEqual([
      "(2017) 10 SCC 1",
      "AIR 2017 SC 4161",
      "2017 Cri LJ 4801",
      "2017 INSC 800",
    ]);
  });

  it("handles citations in judgment prose with punctuation, newlines and NBSPs", () => {
    const text =
      "In K.S. Puttaswamy v. Union of India, (2017) 10 SCC 1, this Court held;\n" +
      "see also Kesavananda Bharati (AIR 1973 SC 1461), and\r\n[1973] Supp. 1 SCR 1.\n" +
      "Recently: 2023 SCC OnLine SC 123; 2024:DHC:1234.";
    const out = parseIndianCitations(text);
    expect(out.map(normalizeIndianCitation)).toEqual([
      "(2017) 10 SCC 1",
      "AIR 1973 SC 1461",
      "[1973] Supp. 1 SCR 1",
      "2023 SCC OnLine SC 123",
      "2024:DHC:1234",
    ]);
    for (const c of out) {
      expect(text.slice(c.index, c.index + c.raw.length)).toBe(c.raw);
    }
  });

  it("reports correct indices across lines, sorted ascending", () => {
    const text = "x\n2023 INSC 123\n\nAIR 1973 SC 1461";
    const out = parseIndianCitations(text);
    expect(out.map((c) => c.index)).toEqual([2, text.indexOf("AIR")]);
  });

  it("dedupes by normalized form and keeps the first occurrence", () => {
    const text = "[1950] SCR 88 then (1950) SCR 88; 1995 Cri LJ 1234 vs 1995 CriLJ 1234; (2017) 10  SCC  1 and (2017) 10 SCC 1";
    const out = parseIndianCitations(text);
    expect(out.map(normalizeIndianCitation)).toEqual(["(1950) SCR 88", "1995 Cri LJ 1234", "(2017) 10 SCC 1"]);
    expect(out[0].index).toBe(0);
    expect(out[1].raw).toBe("1995 Cri LJ 1234");
    expect(out[2].raw).toBe("(2017) 10  SCC  1");
  });

  it("accepts years 1870 and 2100 and rejects 1869 and 2101", () => {
    expect(norm("(1870) 1 SCC 1")).toEqual(["(1870) 1 SCC 1"]);
    expect(norm("2100 INSC 1")).toEqual(["2100 INSC 1"]);
    expect(norm("AIR 1869 SC 1")).toEqual([]);
    expect(norm("2101 INSC 1")).toEqual([]);
    expect(norm("2101:DHC:1")).toEqual([]);
    expect(norm("1869 Cri LJ 1")).toEqual([]);
  });

  it("does not match noise: yearless SCC, clock times, colon dates", () => {
    expect(parseIndianCitations("Section 10 SCC 1 applies")).toEqual([]);
    expect(parseIndianCitations("10 SCC 1")).toEqual([]);
    expect(parseIndianCitations("hearing at 12:30:45 on 2024:12:31")).toEqual([]);
    expect(parseIndianCitations("2024:12:31")).toEqual([]);
    expect(parseIndianCitations("2024:DHC:1234:5")).toEqual([]);
    expect(parseIndianCitations("12024 INSC 1")).toEqual([]);
    expect(parseIndianCitations("XAIR 1973 SC 1461")).toEqual([]);
  });

  it("normalizes case variants of SCC OnLine courts", () => {
    expect(norm("2023 scc online sc 123")).toEqual(["2023 SCC OnLine SC 123"]);
    expect(norm("2021 SCC ONLINE DEL 456")).toEqual(["2021 SCC OnLine Del 456"]);
    expect(norm("2021 SCC OnLine Del 456, 2021 scc online del 456")).toHaveLength(1);
  });

  it("recognises lower-case 'scc' and normalizes it to canonical SCC", () => {
    expect(norm("(2017) 10 scc 1")).toEqual(["(2017) 10 SCC 1"]);
  });

  it("normalizes neutral HC court codes to upper case", () => {
    expect(norm("2024:dhc:1234")).toEqual(["2024:DHC:1234"]);
  });

  it("runs in linear time on 100k-char adversarial inputs", () => {
    const inputs = [
      "(2017) ".repeat(15_000),
      "1".repeat(100_000),
      "2024:".repeat(20_000),
      "(2017)" + " ".repeat(100_000) + "x",
      "[1973] Supp. ".repeat(8_000),
      "2023 SCC OnLine ".repeat(6_500),
      ("lorem ipsum (2017) 10 SCC 1 : AIR 2017 SC 4161 " ).repeat(2_000),
    ];
    for (const s of inputs) {
      const t0 = performance.now();
      parseIndianCitations(s);
      expect(performance.now() - t0).toBeLessThan(200);
    }
  });
});
