import { devLog, log } from "./log";
import { guardedFetch } from "./mcp/client";
import { safeError } from "./safeError";
import {
    normalizeIndianCitation,
    parseIndianCitations,
} from "./indianCitations";
import { firecrawlSearch, firecrawlSelfHosted } from "./webSearch/firecrawl";

const INDIANKANOON_API_BASE = "https://api.indiankanoon.org";
const INDIANKANOON_WEB_BASE = "https://indiankanoon.org";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_CITATIONS = 250;
const VERIFY_CONCURRENCY = 4;
const MAX_AMBIGUOUS_CANDIDATES = 5;

type JsonRecord = Record<string, unknown>;

/** Indian Kanoon `doctypes` values the search accepts for a court filter. */
export const INDIANKANOON_COURT_FILTERS = [
    "supremecourt",
    "highcourts",
    "delhi",
    "bombay",
    "kolkata",
    "chennai",
    "allahabad",
    "gujarat",
    "karnataka",
    "kerala",
    "punjab",
    "tribunals",
] as const;

/** The filter if every comma-separated part is a known value; otherwise none. */
function courtFilter(value: string | undefined): string | null {
    const parts = (value ?? "").trim().split(",");
    return parts.length > 0 &&
        parts.every((part) =>
            (INDIANKANOON_COURT_FILTERS as readonly string[]).includes(part),
        )
        ? parts.join(",")
        : null;
}

/** Repo-authored, safe to show the user as written. */
export const INDIANKANOON_TOKEN_REQUIRED_MESSAGE =
    "Add an Indian Kanoon API token in Settings → Connectors to use this Indian Kanoon tool.";

const CREDENTIALS_MESSAGE =
    "Indian Kanoon rejected the configured API token. Check it in Settings → Connectors.";
const RATE_LIMIT_MESSAGE =
    "Indian Kanoon rate limit exceeded. Try again in a little while.";
const UNAVAILABLE_MESSAGE =
    "Indian Kanoon is unavailable right now. Try again later.";
const BAD_REQUEST_MESSAGE =
    "Indian Kanoon could not process that request. Try rephrasing the query.";

export type IndianKanoonErrorKind =
    | "not_connected"
    | "credentials"
    | "rate_limit"
    | "unavailable"
    | "bad_request";

/** Every message is repo-authored: upstream bodies are never carried. */
export class IndianKanoonError extends Error {
    constructor(readonly kind: IndianKanoonErrorKind) {
        super(
            kind === "not_connected"
                ? INDIANKANOON_TOKEN_REQUIRED_MESSAGE
                : kind === "credentials"
                  ? CREDENTIALS_MESSAGE
                  : kind === "rate_limit"
                    ? RATE_LIMIT_MESSAGE
                    : kind === "bad_request"
                      ? BAD_REQUEST_MESSAGE
                      : UNAVAILABLE_MESSAGE,
        );
        this.name = "IndianKanoonError";
    }
}

// ---------------------------------------------------------------------------
// Small value helpers
// ---------------------------------------------------------------------------

function asString(value: unknown): string | null {
    return typeof value === "string" && value.trim() ? value : null;
}

function asNumber(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** An Indian Kanoon document id: a positive safe integer, or nothing. */
function asTid(value: unknown): number | null {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0
        ? value
        : null;
}

function truncate(value: string | null, maxChars: number): string | null {
    if (!value) return null;
    if (value.length <= maxChars) return value;
    return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

function decodeHtmlEntities(value: string): string {
    return value
        .replace(/&nbsp;/g, " ")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&#(\d+);/g, (_m, code) => safeCodePoint(Number.parseInt(code, 10)))
        .replace(/&#x([0-9a-f]+);/gi, (_m, code) =>
            safeCodePoint(Number.parseInt(code, 16)),
        )
        .replace(/&amp;/g, "&");
}

function safeCodePoint(code: number): string {
    try {
        return String.fromCodePoint(code);
    } catch {
        return "";
    }
}

/**
 * Indian Kanoon returns HTML: judgment text, and `headline` snippets with
 * <b> highlights. Reduce it to plain text; scripts and styles are dropped with
 * their contents, never decoded into text.
 */
/** Lower-cases ASCII only, so every index stays valid in the original. */
const asciiLower = (value: string) =>
    value.replace(/[A-Z]/g, (c) => c.toLowerCase());

const BLOCK_CLOSERS = new Set(["p", "div", "blockquote", "li", "pre", "tr"]);

/** Text with markup removed, in one pass: every scan moves forward and ends the loop when it finds nothing. */
function stripMarkup(html: string): string {
    const lower = asciiLower(html);
    let out = "";
    let i = 0;
    let gtGone = false;
    while (i < html.length) {
        const lt = html.indexOf("<", i);
        if (lt === -1) {
            out += html.slice(i);
            break;
        }
        out += html.slice(i, lt);
        if (lower.startsWith("<!--", lt)) {
            const close = html.indexOf("-->", lt + 4);
            if (close === -1) break;
            i = close + 3;
            continue;
        }
        const name = /^<(\/?)([a-z][a-z0-9]*)/.exec(lower.slice(lt, lt + 12));
        if (!name || gtGone) {
            out += "<";
            i = lt + 1;
            continue;
        }
        const gt = html.indexOf(">", lt + 1);
        if (gt === -1) {
            gtGone = true;
            out += "<";
            i = lt + 1;
            continue;
        }
        const tag = name[2];
        if (!name[1] && (tag === "script" || tag === "style")) {
            // Drop through the closing tag, or to the end if it never comes.
            // A closer inside a quoted string (CSS or script) does not count.
            const closer = `</${tag}`;
            let close = -1;
            let quote = "";
            for (let p = gt + 1; p < html.length; p++) {
                const ch = html[p];
                if (quote) {
                    if (ch === "\\") p++;
                    else if (ch === quote) quote = "";
                } else if (ch === '"' || ch === "'") quote = ch;
                else if (ch === "<" && lower.startsWith(closer, p)) {
                    close = p;
                    break;
                }
            }
            if (close === -1) close = lower.indexOf(closer, gt + 1);
            if (close === -1) break;
            const closeGt = html.indexOf(">", close);
            if (closeGt === -1) break;
            i = closeGt + 1;
            continue;
        }
        if (name[1] && (BLOCK_CLOSERS.has(tag) || /^h[1-6]$/.test(tag))) out += "\n\n";
        else if (!name[1] && tag === "br") out += "\n";
        i = gt + 1;
    }
    return out;
}

export function indianKanoonHtmlToText(value: unknown): string {
    if (typeof value !== "string") return "";
    return decodeHtmlEntities(stripMarkup(value))
        .replace(/[ \t\f\v\u00a0]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function oneLine(value: unknown): string | null {
    const text = indianKanoonHtmlToText(value).replace(/\s+/g, " ").trim();
    return text || null;
}

/** Indian Kanoon's `publishdate` is ISO (`2017-08-24`); the model sees DD/MM/YYYY. */
export function displayDate(iso: string | null): string | null {
    const match = iso && /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
    return match ? `${match[3]}/${match[2]}/${match[1]}` : iso;
}

function calendarDate(y: string, m: string, d: string): string | null {
    const date = new Date(Date.UTC(+y, +m - 1, +d));
    return date.getUTCFullYear() === +y &&
        date.getUTCMonth() === +m - 1 &&
        date.getUTCDate() === +d
        ? `${y.padStart(4, "0")}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`
        : null;
}

function isoDate(value: unknown): string | null {
    const text = asString(value)?.trim();
    if (!text) return null;
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
    if (iso) return calendarDate(iso[1], iso[2], iso[3]);
    const indian = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(text);
    return indian ? calendarDate(indian[3], indian[2], indian[1]) : null;
}

function formInputDate(value: string | undefined): string | null {
    const iso = isoDate(value);
    return iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : null;
}

function documentUrl(tid: number): string {
    return `${INDIANKANOON_WEB_BASE}/doc/${tid}/`;
}

/**
 * The document id of an indiankanoon.org judgment URL, or null for any other
 * host or path. A look-alike host (indiankanoon.org.example.com) is refused.
 */
export function parseIndianKanoonTid(url: string): number | null {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== "indiankanoon.org" && !host.endsWith(".indiankanoon.org")) {
        return null;
    }
    const match = /^\/(?:doc|docfragment)\/(\d+)\/?$/.exec(parsed.pathname);
    return match ? Number(match[1]) : null;
}

// ---------------------------------------------------------------------------
// Indian Kanoon API
// ---------------------------------------------------------------------------

/** The token is the user's or their organization's saved key, never the environment's. */
function authHeaders(apiToken: string): HeadersInit {
    return { Accept: "application/json", Authorization: `Token ${apiToken}` };
}

async function indianKanoonPost(
    path: string,
    params: URLSearchParams | null,
    apiToken: string,
): Promise<JsonRecord> {
    const query = params ? `?${params}` : "";
    const url = `${INDIANKANOON_API_BASE}${path}${query}`;
    devLog("[indiankanoon/api] request", { path });
    let response: Response;
    try {
        // guardedFetch checks the address every connection goes to and drops
        // the token if a redirect leaves Indian Kanoon's origin.
        response = await guardedFetch(
            url,
            {
                method: "POST",
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                headers: authHeaders(apiToken),
            },
            { label: "Indian Kanoon URL" },
        );
    } catch (error) {
        log.warn("indiankanoon", "request failed", safeError(error));
        throw new IndianKanoonError("unavailable");
    }
    devLog("[indiankanoon/api] response", { path, status: response.status });
    if (!response.ok) {
        // The body is never read: it can echo the token or upstream internals.
        throw new IndianKanoonError(
            response.status === 401 || response.status === 403
                ? "credentials"
                : response.status === 429
                  ? "rate_limit"
                  : response.status >= 500
                    ? "unavailable"
                    : "bad_request",
        );
    }
    try {
        const body: unknown = await response.json();
        if (body && typeof body === "object" && !Array.isArray(body)) {
            return body as JsonRecord;
        }
    } catch (error) {
        log.warn("indiankanoon", "invalid response", safeError(error));
    }
    throw new IndianKanoonError("unavailable");
}

type SearchDoc = {
    tid: number;
    title: string | null;
    headline: string | null;
    court: string | null;
    publishDate: string | null;
    citation: string | null;
    numCites: number | null;
};

function searchDocs(data: JsonRecord): SearchDoc[] {
    const docs = Array.isArray(data.docs) ? data.docs : [];
    return docs.flatMap((raw): SearchDoc[] => {
        if (!raw || typeof raw !== "object") return [];
        const doc = raw as JsonRecord;
        const tid = asTid(doc.tid);
        if (!tid) return [];
        return [
            {
                tid,
                title: oneLine(doc.title),
                headline: oneLine(doc.headline),
                court: oneLine(doc.docsource),
                publishDate: isoDate(doc.publishdate),
                citation: oneLine(doc.citation),
                numCites: asNumber(doc.numcites),
            },
        ];
    });
}

async function indianKanoonSearch(
    formInput: string,
    apiToken: string,
    pageNum = 0,
): Promise<SearchDoc[]> {
    const params = new URLSearchParams({
        formInput,
        pagenum: String(pageNum),
    });
    return searchDocs(await indianKanoonPost("/search/", params, apiToken));
}

// ---------------------------------------------------------------------------
// Web-search fallback (Firecrawl, restricted to indiankanoon.org)
// ---------------------------------------------------------------------------

function webSearchUsable(firecrawlKey?: string | null): boolean {
    return !!firecrawlKey?.trim() || firecrawlSelfHosted();
}

/** Indian Kanoon's own search operators mean nothing to a web search. */
function withoutOperators(query: string): string {
    return query.replace(/\b(?:doctypes|fromdate|todate|title|author|bench|cite|citedby):\S+/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
}

async function webSearchDocs(
    query: string,
    firecrawlKey?: string | null,
): Promise<SearchDoc[]> {
    try {
        const results = await firecrawlSearch(
            `site:indiankanoon.org ${withoutOperators(query)}`,
            firecrawlKey?.trim() || null,
            { fetch },
        );
        return results.flatMap((result): SearchDoc[] => {
            const tid = parseIndianKanoonTid(result.url);
            if (!tid) return [];
            return [
                {
                    tid,
                    title: result.title.replace(/\s*-\s*Indian Kanoon\s*$/i, "") || null,
                    headline: result.snippet || null,
                    court: null,
                    publishDate: null,
                    citation: null,
                    numCites: null,
                },
            ];
        });
    } catch (error) {
        log.warn("indiankanoon", "web search failed", safeError(error));
        throw new IndianKanoonError("unavailable");
    }
}

/**
 * Search through the user's Indian Kanoon token. Without one, or when Indian
 * Kanoon refuses it, fall back to a web search of indiankanoon.org when one is
 * usable; the caller is told the results came from the web.
 */
async function searchWithFallback(
    formInput: string,
    apiToken: string | null | undefined,
    firecrawlKey: string | null | undefined,
): Promise<{ docs: SearchDoc[]; fromWeb: boolean }> {
    const token = apiToken?.trim();
    const viaWeb = async () => ({
        docs: await webSearchDocs(formInput, firecrawlKey),
        fromWeb: true,
    });
    if (!token) {
        if (webSearchUsable(firecrawlKey)) return viaWeb();
        throw new IndianKanoonError("not_connected");
    }
    try {
        return { docs: await indianKanoonSearch(formInput, token), fromWeb: false };
    } catch (error) {
        if (
            error instanceof IndianKanoonError &&
            error.kind === "credentials" &&
            webSearchUsable(firecrawlKey)
        ) {
            return viaWeb();
        }
        throw error;
    }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function searchIndianKanoonCaseLaw(args: {
    query?: string;
    court?: string;
    filedAfter?: string;
    filedBefore?: string;
    limit?: number;
    apiToken?: string | null;
    firecrawlKey?: string | null;
}) {
    const query = args.query?.trim();
    if (!query) return { error: "query is required." };
    const limit = Math.max(1, Math.min(20, Math.floor(args.limit ?? 10)));
    const operators: string[] = [];
    const doctypes = courtFilter(args.court);
    if (doctypes) operators.push(`doctypes:${doctypes}`);
    const from = formInputDate(args.filedAfter);
    if (from) operators.push(`fromdate:${from}`);
    const to = formInputDate(args.filedBefore);
    if (to) operators.push(`todate:${to}`);
    const { docs, fromWeb } = await searchWithFallback(
        [query, ...operators].join(" "),
        args.apiToken,
        args.firecrawlKey,
    );
    return {
        query,
        ...(fromWeb ? { source: "web_search" } : {}),
        results: docs.slice(0, limit).map((doc) => ({
            clusterId: doc.tid,
            caseName: doc.title,
            citation: doc.citation,
            court: doc.court,
            dateFiled: displayDate(doc.publishDate),
            citationCount: doc.numCites,
            snippet: doc.headline,
            url: documentUrl(doc.tid),
        })),
    };
}

type VerifyCluster = {
    id: number;
    caseName: string | null;
    dateFiled: string | null;
    court: string | null;
    citations: string[];
    url: string;
    pdfUrl: null;
    subOpinions: [];
};

type VerifyRow = {
    citation: string | null;
    status: "ok" | "ambiguous" | "not_found" | "invalid" | "web_match";
    message: string | null;
    clusters: VerifyCluster[];
};

/** Whether the text names this exact citation: "SCC 1" is not "SCC 11". */
function mentions(text: string | null | undefined, normalized: string): boolean {
    return parseIndianCitations(text ?? "").some(
        (c) => normalizeIndianCitation(c) === normalized,
    );
}

function toCluster(doc: SearchDoc, normalized: string): VerifyCluster {
    return {
        id: doc.tid,
        caseName: doc.title,
        dateFiled: doc.publishDate,
        court: doc.court,
        citations: [normalized],
        url: documentUrl(doc.tid),
        pdfUrl: null,
        subOpinions: [],
    };
}

/**
 * Pick the document a citation names. A document whose own title or citation
 * carries it wins; otherwise documents that merely quote it in a snippet are
 * returned as candidates, most-cited first, for the model to disambiguate.
 */
function matchCitation(
    docs: SearchDoc[],
    normalized: string,
    fromWeb: boolean,
): VerifyRow {
    const own = docs.filter(
        (doc) => mentions(doc.citation, normalized) || mentions(doc.title, normalized),
    );
    const quoting = docs.filter(
        (doc) => !own.includes(doc) && mentions(doc.headline, normalized),
    );
    const byCites = (a: SearchDoc, b: SearchDoc) =>
        (b.numCites ?? 0) - (a.numCites ?? 0);
    if (own.length === 1) {
        const doc = own[0];
        return {
            citation: normalized,
            status: fromWeb ? "web_match" : "ok",
            message: fromWeb
                ? "Found by web search of indiankanoon.org; less authoritative than the Indian Kanoon API."
                : "Verified on Indian Kanoon. Read the judgment before relying on it.",
            clusters: [toCluster(doc, normalized)],
        };
    }
    const candidates = (own.length ? own : quoting).sort(byCites);
    if (candidates.length === 0) {
        return {
            citation: normalized,
            status: "not_found",
            message: "No Indian Kanoon document matched this citation. Treat it as unverified.",
            clusters: [],
        };
    }
    return {
        citation: normalized,
        status: "ambiguous",
        message: fromWeb
            ? "Several candidates from a web search of indiankanoon.org; less authoritative and none confirmed. Do not cite one until you have read it."
            : "More than one document may match this citation; confirm the right one.",
        clusters: candidates
            .slice(0, MAX_AMBIGUOUS_CANDIDATES)
            .map((doc) => toCluster(doc, normalized)),
    };
}

/** Only a verified match (or a single flagged web match) is linkable; ambiguous candidates are not. */
function citationLinks(rows: VerifyRow[]) {
    return rows
        .filter((row) => row.status === "ok" || row.status === "web_match")
        .flatMap((row) =>
        row.clusters.map((cluster) => {
            const label = [cluster.caseName, row.citation].filter(Boolean).join(", ");
            return {
                clusterId: cluster.id,
                citation: row.citation,
                caseName: cluster.caseName,
                court: cluster.court,
                dateFiled: displayDate(cluster.dateFiled),
                dateFiledIso: cluster.dateFiled,
                pdfUrl: cluster.pdfUrl,
                url: cluster.url,
                markdown: `[${label || cluster.url}](${cluster.url})`,
            };
        }),
    );
}

export async function verifyIndianKanoonCitations(args: {
    citations?: string[];
    apiToken?: string | null;
    firecrawlKey?: string | null;
}) {
    const inputs = Array.isArray(args.citations)
        ? args.citations
              .map((c) => (typeof c === "string" ? c.trim() : ""))
              .filter(Boolean)
              .slice(0, MAX_CITATIONS)
        : [];
    if (inputs.length === 0) {
        return { error: "Provide at least one citation." };
    }

    const rows: VerifyRow[] = new Array(inputs.length);
    const lookups = new Map<string, Promise<VerifyRow>>();
    let fromWeb = false;
    const lookup = (normalized: string) => {
        let pending = lookups.get(normalized);
        if (!pending) {
            pending = searchWithFallback(
                `"${normalized}"`,
                args.apiToken,
                args.firecrawlKey,
            ).then((found) => {
                fromWeb ||= found.fromWeb;
                return matchCitation(found.docs, normalized, found.fromWeb);
            });
            lookups.set(normalized, pending);
        }
        return pending;
    };

    let next = 0;
    const worker = async () => {
        while (next < inputs.length) {
            const index = next++;
            const parsed = parseIndianCitations(inputs[index])[0];
            rows[index] = parsed
                ? await lookup(normalizeIndianCitation(parsed))
                : {
                      citation: inputs[index],
                      status: "invalid",
                      message:
                          "Not a recognised Indian citation (SCC, SCC OnLine, AIR, SCR, Cri LJ, INSC or High Court neutral citation).",
                      clusters: [],
                  };
        }
    };
    await Promise.all(
        Array.from({ length: Math.min(VERIFY_CONCURRENCY, inputs.length) }, worker),
    );

    return {
        citationsSubmitted: inputs.length,
        ...(fromWeb ? { source: "web_search" } : {}),
        citationLinks: citationLinks(rows),
        results: rows,
    };
}

export async function getIndianKanoonCaseOpinions(args: {
    clusterId?: number;
    includeFullText?: boolean;
    maxChars?: number;
    apiToken?: string | null;
}) {
    const tid = Math.floor(args.clusterId ?? 0);
    if (!Number.isFinite(tid) || tid < 1) {
        return { error: "clusterId is required." };
    }
    const maxChars = Math.max(1000, Math.min(50000, args.maxChars ?? 12000));
    const token = args.apiToken?.trim();
    if (!token) throw new IndianKanoonError("not_connected");

    const data = await indianKanoonPost(`/doc/${tid}/`, null, token);
    const text = indianKanoonHtmlToText(data.doc);
    const limit = args.includeFullText ? maxChars : Math.min(3000, maxChars);
    return {
        id: tid,
        caseName: oneLine(data.title),
        court: oneLine(data.docsource),
        dateFiled: isoDate(data.publishdate),
        citations: [] as string[],
        url: documentUrl(tid),
        pdfUrl: null,
        opinions: [
            {
                opinionId: tid,
                type: "judgment",
                author: null,
                url: documentUrl(tid),
                text: truncate(text, limit),
                html: null,
            },
        ],
        textTruncated: text.length > limit,
        source: "api",
    };
}

export async function getIndianKanoonCases(args: {
    clusterIds?: number[];
    includeFullText?: boolean;
    maxChars?: number;
    apiToken?: string | null;
}) {
    const clusterIds = Array.from(
        new Set(
            (args.clusterIds ?? [])
                .map((value) => Math.floor(value))
                .filter((value) => Number.isFinite(value) && value > 0),
        ),
    );
    if (!clusterIds.length) {
        return { error: "clusterIds is required.", cases: [] };
    }

    const cases = await Promise.all(
        clusterIds.map(async (clusterId) => {
            try {
                const result = await getIndianKanoonCaseOpinions({
                    clusterId,
                    includeFullText: args.includeFullText,
                    maxChars: args.maxChars,
                    apiToken: args.apiToken,
                });
                return { clusterId, ...result };
            } catch (err) {
                return {
                    clusterId,
                    id: clusterId,
                    opinions: [],
                    error:
                        err instanceof IndianKanoonError
                            ? err.message
                            : "Indian Kanoon case fetch failed.",
                };
            }
        }),
    );

    return { cases };
}
