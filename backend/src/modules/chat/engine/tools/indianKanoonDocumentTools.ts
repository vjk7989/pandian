import {
    normalizeIndianCitation,
    parseIndianCitations,
} from "../../../../lib/indianCitations";
import { findRepealedSectionRefs } from "../../../../lib/indianStatutes";
import {
    displayDate,
    getIndianKanoonCaseOpinions,
    verifyIndianKanoonCitations,
} from "../../../../lib/indiankanoon";
import { verifyQuoteAgainstSource } from "../verifyCitations";

export const MAX_DOCUMENT_CITATIONS = 100;
const MAX_REPEALED_FINDINGS = 50;
const SNIPPET_CHARS = 200;
const MAX_PASSAGE_CHARS = 5_000;

type VerifyRow = {
    citation: string | null;
    status: string;
    message: string | null;
    clusters: {
        id: number;
        caseName: string | null;
        court: string | null;
        dateFiled: string | null;
    }[];
};

export type CitationLink = {
    clusterId?: number | null;
    [key: string]: unknown;
};

type VerifyResult = {
    error?: string;
    source?: string;
    citationLinks?: CitationLink[];
    results?: VerifyRow[];
};

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

/** A cut point that never lands between the two halves of a surrogate pair. */
function safeCut(text: string, at: number): number {
    return at > 0 && at < text.length && isLowSurrogate(text.charCodeAt(at)) ? at - 1 : at;
}

function snippetAround(text: string, index: number, length: number): string {
    const start = safeCut(text, Math.max(0, index - 80));
    const end = safeCut(text, Math.min(text.length, index + length + 80));
    const snippet = text.slice(start, end).replace(/\s+/g, " ").trim();
    if (snippet.length <= SNIPPET_CHARS) return snippet;
    // Keep room for the ellipsis, and step back off a high surrogate.
    let cut = SNIPPET_CHARS - 1;
    if (isHighSurrogate(snippet.charCodeAt(cut - 1))) cut -= 1;
    return `${snippet.slice(0, cut)}…`;
}

/**
 * The report on one document's citations. `citationLinks` are the verified
 * matches for the caller to register as citable cases, exactly as the
 * verify tool does.
 */
export async function verifyDocumentCitations(args: {
    text: string;
    apiToken?: string | null;
    firecrawlKey?: string | null;
}): Promise<{ report: Record<string, unknown>; citationLinks: CitationLink[]; checked: number; matched: number }> {
    const repealed = findRepealedSectionRefs(args.text);
    const repealedFindings = repealed.slice(0, MAX_REPEALED_FINDINGS).map((ref) => ({
        text: ref.raw,
        act: ref.act,
        section: ref.section,
        replacement: ref.mapped
            ? {
                  act: ref.mapped.to.act,
                  section: ref.mapped.to.section,
                  subject: ref.mapped.subject,
                  ...(ref.mapped.note ? { note: ref.mapped.note } : {}),
              }
            : null,
    }));
    const repealedNote =
        repealed.length > MAX_REPEALED_FINDINGS
            ? `Only the first ${MAX_REPEALED_FINDINGS} of ${repealed.length} repealed-section references are listed.`
            : undefined;

    // parseIndianCitations de-duplicates by normalised form, keeping first sight.
    const found = parseIndianCitations(args.text);
    const checked = found.slice(0, MAX_DOCUMENT_CITATIONS);
    const base = {
        citations_found: found.length,
        repealed_sections: repealedFindings,
        ...(repealedNote ? { repealed_sections_note: repealedNote } : {}),
    };
    if (checked.length === 0) {
        return {
            report: {
                ...base,
                citations: [],
                note: "No Indian case citations (SCC, SCC OnLine, AIR, SCR, Cri LJ, INSC or High Court neutral) were found in this document.",
            },
            citationLinks: [],
            checked: 0,
            matched: 0,
        };
    }

    const result = (await verifyIndianKanoonCitations({
        citations: checked.map(normalizeIndianCitation),
        apiToken: args.apiToken,
        firecrawlKey: args.firecrawlKey,
    })) as VerifyResult;
    if (result.error) throw new Error("Indian Kanoon citation check failed.");
    const rows = result.results ?? [];
    let matched = 0;
    const citations = checked.map((citation, index) => {
        const row = rows[index];
        const single = row && row.clusters.length === 1 ? row.clusters[0] : null;
        const isMatch = row?.status === "ok" || row?.status === "web_match";
        if (isMatch && single) matched += 1;
        return {
            citation: normalizeIndianCitation(citation),
            status: row?.status ?? "not_found",
            ...(row?.message ? { message: row.message } : {}),
            ...(isMatch && single
                ? {
                      match: {
                          case_id: single.id,
                          title: single.caseName,
                          court: single.court,
                          date: displayDate(single.dateFiled),
                      },
                  }
                : {}),
            ...(row?.status === "ambiguous"
                ? { candidates: row.clusters.map((c) => ({ case_id: c.id, title: c.caseName })) }
                : {}),
            appears_in: snippetAround(args.text, citation.index, citation.raw.length),
        };
    });
    return {
        report: {
            ...base,
            citations_checked: citations.length,
            ...(found.length > checked.length
                ? {
                      note: `Only the first ${MAX_DOCUMENT_CITATIONS} of ${found.length} distinct citations were checked.`,
                  }
                : {}),
            ...(result.source ? { source: result.source } : {}),
            citations,
        },
        citationLinks: result.citationLinks ?? [],
        checked: citations.length,
        matched,
    };
}

type CompareFound = "exact" | "close" | "not_found";

/** Whether a passage is in a judgment. Never reports a match it did not find. */
export async function comparePassage(args: {
    citation?: string;
    caseId?: number;
    passage: string;
    apiToken?: string | null;
    firecrawlKey?: string | null;
}): Promise<{
    result: Record<string, unknown>;
    fetchedCase?: unknown;
}> {
    const passage = args.passage.trim();
    if (!passage) return { result: { error: "passage is required." } };
    if (passage.length > MAX_PASSAGE_CHARS) {
        return {
            result: {
                found: "not_found",
                comparison: "not_performed",
                error: `passage is too long; compare at most ${MAX_PASSAGE_CHARS} characters.`,
            },
        };
    }

    let tid = Number.isFinite(args.caseId) ? Math.floor(args.caseId ?? 0) : 0;
    if (tid < 1) {
        const citation = args.citation?.trim();
        if (!citation) {
            return { result: { error: "Provide a citation or a case_id." } };
        }
        const verified = (await verifyIndianKanoonCitations({
            citations: [citation],
            apiToken: args.apiToken,
            firecrawlKey: args.firecrawlKey,
        })) as VerifyResult;
        if (verified.error) return { result: { error: verified.error } };
        const row = verified.results?.[0];
        if (!row || row.status !== "ok" || row.clusters.length !== 1) {
            return {
                result: {
                    found: "not_found",
                    comparison: "not_performed",
                    citation_status: row?.status ?? "not_found",
                    message:
                        row?.message ??
                        "The citation could not be matched to a single judgment, so the passage was not compared.",
                    ...(row?.status === "ambiguous"
                        ? { candidates: row.clusters.map((c) => ({ case_id: c.id, title: c.caseName })) }
                        : {}),
                },
            };
        }
        tid = row.clusters[0].id;
    }

    const fetched = (await getIndianKanoonCaseOpinions({
        clusterId: tid,
        includeFullText: true,
        maxChars: 50_000,
        apiToken: args.apiToken,
    })) as {
        error?: string;
        caseName?: string | null;
        court?: string | null;
        dateFiled?: string | null;
        opinions?: { text?: string | null }[];
        textTruncated?: boolean;
    };
    if (fetched.error) return { result: { error: fetched.error } };
    const text = fetched.opinions?.[0]?.text ?? "";
    const verification = verifyQuoteAgainstSource(text, passage);
    const found: CompareFound = verification.verified
        ? verification.needs_correction
            ? "close"
            : "exact"
        : "not_found";
    return {
        fetchedCase: fetched,
        result: {
            found,
            case: {
                case_id: tid,
                title: fetched.caseName ?? null,
                court: fetched.court ?? null,
                date: displayDate(fetched.dateFiled ?? null),
            },
            ...(verification.verified
                ? {
                      excerpt: verification.source_excerpt,
                      ...(verification.start_char !== undefined
                          ? { position: { start_char: verification.start_char, end_char: verification.end_char } }
                          : {}),
                      ...(found === "close"
                          ? { note: "The judgment words the passage slightly differently (spacing, case or punctuation). Quote the excerpt, not the passage." }
                          : {}),
                  }
                : {
                      note: fetched.textTruncated
                          ? "The passage was not found in the part of the judgment that was read (the text was truncated). Do not say it is in the judgment."
                          : "The passage was not found in the judgment. Do not say it is in the judgment.",
                  }),
        },
    };
}
