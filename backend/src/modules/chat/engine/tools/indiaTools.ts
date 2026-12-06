import { z } from "zod";
import { mapSection, type StatuteMapping } from "../../../../lib/indianStatutes";
import statuteData from "../../../../lib/indianStatutes.data.json";
import {
  computeLimitation,
  LIMITATION_ARTICLES,
  LimitationError,
} from "../../../../lib/limitation";

export const MAP_STATUTE_SECTION_TOOL_NAME = "map_statute_section";
export const COMPUTE_LIMITATION_TOOL_NAME = "compute_limitation";

export const INDIA_TOOLS = [
  {
    type: "function",
    function: {
      name: MAP_STATUTE_SECTION_TOOL_NAME,
      description:
        "Map a section between the old and new Indian criminal codes, in either direction: IPC and BNS, CrPC and BNSS, Indian Evidence Act and BSA. Use it whenever you cite or are asked about such a section. Returns a list of matches; a bare number such as \"103\" returns every sub-section mapping (103(1), 103(2) ...).",
      parameters: {
        type: "object",
        properties: {
          act: {
            type: "string",
            description:
              'The act the section belongs to, e.g. "IPC", "BNS", "CrPC", "BNSS", "Evidence Act", "BSA".',
          },
          section: {
            type: "string",
            description: 'The section number, e.g. "302" or "498A".',
          },
        },
        required: ["act", "section"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: COMPUTE_LIMITATION_TOOL_NAME,
      description:
        "Compute the last date to sue or appeal under the Limitation Act, 1963 for a Schedule article. Do not calculate limitation dates by hand.",
      parameters: {
        type: "object",
        properties: {
          article: {
            type: "string",
            description: `Article of the Schedule to the Limitation Act, 1963. Supported: ${LIMITATION_ARTICLES.map((a) => a.article).join(", ")}.`,
          },
          start_date: {
            type: "string",
            description:
              "Date from which limitation runs, as DD/MM/YYYY or YYYY-MM-DD.",
          },
          closed_days: {
            type: "array",
            items: { type: "string" },
            description:
              "Optional dates on which the court was closed, as DD/MM/YYYY or YYYY-MM-DD. If the last day falls on one, the period extends to the next day the court is open (section 4).",
          },
        },
        required: ["article", "start_date"],
        additionalProperties: false,
      },
    },
  },
];

const text = (max: number) =>
  z
    .union([z.string(), z.number()])
    .transform(String)
    .pipe(z.string().trim().min(1).max(max));
const mapArgs = z.object({ act: text(100), section: text(100) });
const limitationArgs = z.object({
  article: text(100),
  start_date: text(100),
  closed_days: z.array(z.string().max(20)).max(366).optional(),
});

/** "u/s 302", "S.302", "Section 302." and "§302" all mean "302". */
function stripSectionPrefix(section: string): string {
  return section
    .replace(/^(?:section|sec\.?|s\.?|u\/s\.?|§)\s*(?=\d)/i, "")
    .replace(/\.$/, "")
    .trim();
}

const ROWS = (statuteData as { rows: StatuteMapping[] }).rows;

/** Every mapping, in both directions, whose section is `base` or `base(...)` in the given act. */
function subSectionMappings(act: string, base: string): StatuteMapping[] {
  const sides = ROWS.flatMap((r) => [
    { side: r.from, other: r.to, row: r },
    { side: r.to, other: r.from, row: r },
  ]);
  // The library resolves act names; learn the canonical one by probing it.
  const canonical = sides.find(
    (s) => mapSection(act, s.side.section)?.from.act === s.side.act,
  )?.side.act;
  if (!canonical) return [];
  const wanted = base.toUpperCase();
  return sides
    .filter(
      (s) =>
        s.side.act === canonical &&
        s.side.section.replace(/\(.*$/, "").toUpperCase() === wanted,
    )
    .map((s) => ({
      from: s.side,
      to: s.other,
      subject: s.row.subject,
      ...(s.row.note ? { note: s.row.note } : {}),
    }));
}

export function runMapStatuteSection(args: unknown): string {
  const parsed = mapArgs.safeParse(args);
  if (!parsed.success) {
    return JSON.stringify({ error: "Provide both act and section." });
  }
  const act = parsed.data.act.trim();
  const section = stripSectionPrefix(parsed.data.section);
  const exact = mapSection(act, section);
  const subs = section.includes("(")
    ? []
    : subSectionMappings(act, section.replace(/\s+/g, ""));
  const matches = exact
    ? [exact, ...subs.filter((m) => m.from.section !== exact.from.section)]
    : subs;
  if (matches.length === 0) {
    return JSON.stringify({
      found: false,
      message: `No mapping found for ${act} section ${section}. Do not guess the corresponding section; say it is unverified.`,
    });
  }
  return JSON.stringify({
    found: true,
    matches: matches.map((m) => ({
      from: m.from,
      to: m.to,
      subject: m.subject,
      ...(m.note ? { note: m.note } : {}),
    })),
  });
}

export function runComputeLimitation(args: unknown): string {
  const parsed = limitationArgs.safeParse(args);
  if (!parsed.success) {
    return JSON.stringify({
      error: "Provide article and start_date (DD/MM/YYYY or YYYY-MM-DD).",
    });
  }
  try {
    const r = computeLimitation({
      article: parsed.data.article,
      startDate: parsed.data.start_date,
      closedDays: parsed.data.closed_days,
    });
    return JSON.stringify(r);
  } catch (e) {
    if (e instanceof LimitationError) {
      return JSON.stringify({
        error: e.message,
        code: e.code,
        ...(e.code === "unknown_article"
          ? {
              valid_articles: LIMITATION_ARTICLES.map(
                (a) => `${a.article}: ${a.description}`,
              ),
            }
          : {}),
      });
    }
    throw e;
  }
}
