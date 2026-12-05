export type IndianCitationReporter =
  | "SCC"
  | "SCC OnLine"
  | "AIR"
  | "SCR"
  | "Cri LJ"
  | "INSC"
  | "HC Neutral";

export interface IndianCitation {
  raw: string;
  reporter: IndianCitationReporter;
  year: number;
  volume?: string;
  page?: string;
  number?: string;
  court?: string;
  index: number;
}

const START = String.raw`(?<![\w:])`;
const END = String.raw`(?![\w:])`;

type Build = (m: RegExpExecArray) => Omit<IndianCitation, "raw" | "index">;

const PATTERNS: Array<{ re: RegExp; build: Build }> = [
  {
    // "(2017) 10 SCC 1", "2017 (10) SCC 1", "[2017] 10 SCC 1"; "S.C.C." also.
    re: new RegExp(
      String.raw`${START}(?:\((\d{4})\)\s*(\d+)|(\d{4})\s*\((\d+)\)|\[(\d{4})\]\s*(\d+))\s+S\.?\s?C\.?\s?C\.?\s+(\d+)${END}`,
      "gi",
    ),
    build: (m) => ({
      reporter: "SCC",
      year: +(m[1] ?? m[3] ?? m[5]),
      volume: m[2] ?? m[4] ?? m[6],
      page: m[7],
    }),
  },
  {
    re: new RegExp(String.raw`${START}(\d{4})\s+SCC\s+OnLine\s+([A-Za-z]{2,6})\s+(\d+)${END}`, "gi"),
    build: (m) => ({ reporter: "SCC OnLine", year: +m[1], court: m[2], number: m[3] }),
  },
  {
    re: new RegExp(
      String.raw`${START}A\.?\s?I\.?\s?R\.?\s+(\d{4})\s+([A-Z](?:\.?[A-Za-z]){1,5}\.?)\s+(\d+)${END}`,
      "gi",
    ),
    build: (m) => ({ reporter: "AIR", year: +m[1], court: m[2].replace(/\./g, ""), page: m[3] }),
  },
  {
    re: new RegExp(
      String.raw`${START}[(\[](\d{4})[)\]]\s*(?:(Supp\.?(?:\s*\d+)?|\d+)\s+)?S\.?\s?C\.?\s?R\.?\s+(\d+)${END}`,
      "gi",
    ),
    build: (m) => ({
      reporter: "SCR",
      year: +m[1],
      ...(m[2] ? { volume: m[2].replace(/^Supp\.?\s*/i, "Supp. ").trim() } : {}),
      page: m[3],
    }),
  },
  {
    re: new RegExp(String.raw`${START}(\d{4})\s+Cri\.?\s?L\.?\s?J\.?\s+(\d+)${END}`, "gi"),
    build: (m) => ({ reporter: "Cri LJ", year: +m[1], page: m[2] }),
  },
  {
    re: new RegExp(String.raw`${START}(\d{4})\s+INSC\s+(\d+)${END}`, "gi"),
    build: (m) => ({ reporter: "INSC", year: +m[1], number: m[2] }),
  },
  {
    re: new RegExp(String.raw`${START}(\d{4}):([A-Za-z][A-Za-z]*(?:-[A-Za-z]+)?):(\d+)${END}`, "g"),
    build: (m) => ({
      reporter: "HC Neutral",
      year: +m[1],
      court: m[2].toUpperCase(),
      number: m[3],
    }),
  },
];

export function normalizeIndianCitation(c: IndianCitation): string {
  switch (c.reporter) {
    case "SCC":
      return `(${c.year}) ${c.volume} SCC ${c.page}`;
    case "SCC OnLine":
      return `${c.year} SCC OnLine ${courtCode(c.court)} ${c.number}`;
    case "AIR":
      return `AIR ${c.year} ${courtCode(c.court)} ${c.page}`;
    case "SCR":
      return c.volume
        ? `[${c.year}] ${c.volume} SCR ${c.page}`
        : `(${c.year}) SCR ${c.page}`;
    case "Cri LJ":
      return `${c.year} Cri LJ ${c.page}`;
    case "INSC":
      return `${c.year} INSC ${c.number}`;
    case "HC Neutral":
      return `${c.year}:${c.court}:${c.number}`;
  }
}

function titleCase(s = ""): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

export function parseIndianCitations(text: string): IndianCitation[] {
  if (!text || !text.trim()) return [];
  const found: IndianCitation[] = [];
  for (const { re, build } of PATTERNS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const parts = build(m);
      if (parts.year < 1870 || parts.year > 2100) continue;
      found.push({ raw: m[0], index: m.index, ...parts });
    }
  }
  found.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  return found.filter((c) => {
    const key = normalizeIndianCitation(c);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function courtCode(s = ""): string {
  return s.length <= 2 ? s.toUpperCase() : titleCase(s);
}
