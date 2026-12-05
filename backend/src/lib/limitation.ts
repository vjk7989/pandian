export interface LimitationPeriod {
  years?: number;
  months?: number;
  days?: number;
}

export interface LimitationArticle {
  article: string;
  description: string;
  period: LimitationPeriod;
}

export const LIMITATION_ARTICLES: readonly LimitationArticle[] = [
  { article: "54", description: "Suit for specific performance of a contract", period: { years: 3 } },
  { article: "58", description: "Suit to obtain any other declaration", period: { years: 3 } },
  { article: "65", description: "Suit for possession of immovable property based on title", period: { years: 12 } },
  { article: "113", description: "Suit for which no period of limitation is provided elsewhere (residuary)", period: { years: 3 } },
  { article: "116(a)", description: "Appeal under the Code of Civil Procedure to a High Court", period: { days: 90 } },
  { article: "116(b)", description: "Appeal under the Code of Civil Procedure to any other court", period: { days: 30 } },
  { article: "117", description: "Appeal from a decree or order of a High Court to the same High Court", period: { days: 30 } },
  { article: "123", description: "Application to set aside a decree passed ex parte", period: { days: 30 } },
  { article: "136", description: "Application for execution of a decree (other than a mortgage decree) or order of a civil court", period: { years: 12 } },
  { article: "137", description: "Application for which no period of limitation is provided elsewhere (residuary)", period: { years: 3 } },
];

export class LimitationError extends Error {
  constructor(
    readonly code: "invalid_date" | "unknown_article",
    message: string,
  ) {
    super(message);
    this.name = "LimitationError";
  }
}

export interface LimitationResult {
  article: string;
  description: string;
  period: LimitationPeriod;
  startDate: string;
  lastDate: string;
  rule: string;
}

function parseDate(input: string): Date {
  const s = String(input ?? "").trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (match) {
    [y, m, d] = [+match[1], +match[2], +match[3]];
  } else if ((match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) {
    [d, m, y] = [+match[1], +match[2], +match[3]];
  } else {
    throw new LimitationError("invalid_date", `Unrecognised date: ${s}`);
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw new LimitationError("invalid_date", `Not a real calendar date: ${s}`);
  }
  return date;
}

function format(date: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(date.getUTCDate())}/${p(date.getUTCMonth() + 1)}/${p(date.getUTCFullYear(), 4)}`;
}

/** Adds years/months first (day clamped to the target month's last day), then days. */
function addPeriod(start: Date, { years = 0, months = 0, days = 0 }: LimitationPeriod): Date {
  const total = start.getUTCMonth() + years * 12 + months;
  const year = start.getUTCFullYear() + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const lastOfMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const base = Date.UTC(year, month, Math.min(start.getUTCDate(), lastOfMonth));
  return new Date(base + days * 86_400_000);
}

function findArticle(article: string): LimitationArticle {
  const key = String(article ?? "").toLowerCase().replace(/^art(icle|\.)?/, "").replace(/\s+/g, "");
  const found = LIMITATION_ARTICLES.find((a) => a.article === key);
  if (!found) {
    throw new LimitationError("unknown_article", `Unsupported Limitation Act article: ${article}`);
  }
  return found;
}

/**
 * Limitation Act, 1963. Section 12(1): the day from which the period is reckoned is
 * excluded, so lastDate = startDate + period. Month/year periods keep the day of month,
 * clamped to the end of a shorter month (31/01 + 1 month = 28/02 or 29/02).
 * Section 4: if that date is a closed day, the next date not in closedDays is used.
 */
export function computeLimitation(input: {
  article: string;
  startDate: string;
  closedDays?: string[];
}): LimitationResult {
  const art = findArticle(input.article);
  const start = parseDate(input.startDate);
  const closed = new Set((input.closedDays ?? []).map((d) => parseDate(d).getTime()));
  let last = addPeriod(start, art.period);
  let rule = `Limitation Act, 1963, Schedule, Article ${art.article}; section 12(1): the day from which the period is reckoned is excluded.`;
  const computed = format(last);
  while (closed.has(last.getTime())) last = new Date(last.getTime() + 86_400_000);
  if (format(last) !== computed) {
    rule += ` Section 4: the prescribed period expired on ${computed}, when the court was closed, so the last date is the next day the court reopens.`;
  }
  return {
    article: art.article,
    description: art.description,
    period: { ...art.period },
    startDate: format(start),
    lastDate: format(last),
    rule,
  };
}
