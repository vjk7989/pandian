import data from "./indianStatutes.data.json";

export interface StatuteRef {
  act: string;
  section: string;
}

export interface StatuteMapping {
  from: StatuteRef;
  to: StatuteRef;
  subject: string;
  note?: string;
}

export interface RepealedSectionRef {
  raw: string;
  act: "IPC" | "CrPC" | "IEA";
  section: string;
  mapped: StatuteMapping | null;
}

const ACT_ALIASES: Record<string, string> = {
  ipc: "IPC",
  indianpenalcode: "IPC",
  bns: "BNS",
  bharatiyanyayasanhita: "BNS",
  crpc: "CrPC",
  codeofcriminalprocedure: "CrPC",
  bnss: "BNSS",
  bharatiyanagariksurakshasanhita: "BNSS",
  iea: "IEA",
  indianevidenceact: "IEA",
  evidenceact: "IEA",
  bsa: "BSA",
  bharatiyasakshyaadhiniyam: "BSA",
};

function normalizeAct(act: string): string | null {
  const key = act.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/(1860|1973|1872|2023)$/, "");
  return ACT_ALIASES[key] ?? null;
}

function normalizeSection(section: string): string {
  return section
    .replace(/\s+/g, "")
    .replace(/\([^)]*\)/g, (g) => g.toLowerCase())
    .replace(/^(\d+)([a-z]+)/i, (_m, n: string, l: string) => n + l.toUpperCase());
}

const ROWS = (data as { rows: StatuteMapping[] }).rows;
const key = (act: string, section: string) => `${act}|${section}`;
const FORWARD = new Map<string, StatuteMapping>();
const REVERSE = new Map<string, StatuteMapping>();
for (const row of ROWS) {
  FORWARD.set(key(row.from.act, row.from.section), row);
  REVERSE.set(key(row.to.act, row.to.section), {
    from: row.to,
    to: row.from,
    subject: row.subject,
    ...(row.note ? { note: row.note } : {}),
  });
}

/** Maps a section in either direction; `from` is always the section asked about. */
export function mapSection(act: string, section: string): StatuteMapping | null {
  const a = normalizeAct(act);
  if (!a) return null;
  const k = key(a, normalizeSection(section));
  return FORWARD.get(k) ?? REVERSE.get(k) ?? null;
}

const ACT_PATTERN = String.raw`(I\.?\s?P\.?\s?C|Indian\s+Penal\s+Code|Cr\.?\s?P\.?\s?C|Code\s+of\s+Criminal\s+Procedure|I\.?\s?E\.?\s?A|Indian\s+Evidence\s+Act|Evidence\s+Act)(?![A-Za-z])\.?(?:\s*,?\s*(?:1860|1973|1872))?`;
const REF_RE = new RegExp(
  String.raw`(?<![A-Za-z])(?:Sections?|Secs?\.?|S\.|u\/s\.?|ss\.)\s*(\d+\s?[A-Za-z]?(?:\s?\(\s?\d+\s?\))?)\s*(?:of\s+the\s+|of\s+)?` +
    ACT_PATTERN,
  "gi",
);

export function findRepealedSectionRefs(text: string): RepealedSectionRef[] {
  const out: RepealedSectionRef[] = [];
  REF_RE.lastIndex = 0;
  for (let m = REF_RE.exec(text); m; m = REF_RE.exec(text)) {
    const act = normalizeAct(m[2].replace(/\s+/g, " "));
    if (act !== "IPC" && act !== "CrPC" && act !== "IEA") continue;
    const section = normalizeSection(m[1]);
    out.push({ raw: m[0], act, section, mapped: mapSection(act, section) });
  }
  return out;
}
