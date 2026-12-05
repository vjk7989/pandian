
import { INDIANKANOON_COURT_FILTERS } from "../../../../lib/indiankanoon";

export { INDIANKANOON_COURT_FILTERS };
export type { IndianKanoonToolEvent } from "@pandian/contracts";

export type { CaseCitationEvent } from "@pandian/contracts";

export const INDIANKANOON_TOOL_NAMES = {
    searchCaseLaw: "indiankanoon_search_case_law",
    getCases: "indiankanoon_get_cases",
    findInCase: "indiankanoon_find_in_case",
    readCase: "indiankanoon_read_case",
    verifyCitations: "indiankanoon_verify_citations",
} as const;

export const INDIANKANOON_DOCUMENT_TOOL_NAMES = {
    verifyDocumentCitations: "verify_document_citations",
    comparePassage: "compare_passage",
} as const;

export const INDIANKANOON_SYSTEM_PROMPT = `CASE LAW RESEARCH:
Use Indian Kanoon for Indian case law. Prefer Supreme Court judgments and those of the High Court with jurisdiction; note the bench strength, since a larger bench outweighs a smaller one.

Workflow:
1. To find authority, call indiankanoon_search_case_law with a short query. Use \`court\` to narrow to a court and DD/MM/YYYY filters for dates.
2. If you have reporter citations, verify them with indiankanoon_verify_citations using only clean citations: {"citations":["(2017) 10 SCC 1","AIR 1973 SC 1461","2023 INSC 123"]}. Never pass case names to this tool. Verify every citation before you cite it.
3. Fetch matched judgments with indiankanoon_get_cases, using the clusterId (the Indian Kanoon document id).
4. Get cite-worthy text from the fetched cases with indiankanoon_find_in_case. Use short 1-3 word searches, maximum 3 searches per assistant turn.
5. If snippets are not enough, read the judgment with indiankanoon_read_case. Read the judgment before relying on it.

Two more tools: when the user has shared case files or a draft, call verify_document_citations on the document to check its citations and flag repealed IPC, CrPC or Evidence Act sections; to check that a quoted passage is really in a judgment, call compare_passage.

Verification statuses:
- ok: the citation matched one judgment.
- ambiguous: several judgments may match; confirm the right one by reading it or searching, and do not cite it until then.
- not_found or invalid: the citation could not be verified. Say it is unverified; never invent or guess a citation.
- web_match: found only by a web search of indiankanoon.org, which is less authoritative. Tell the user, and advise checking the judgment against the official report.

Citation rules:
- Final case citations must be based on judgment text or passage snippets supplied in this turn. Do not cite cases based only on memory, metadata, search results, citationLinks, or verification results.
- If you mention an Indian Kanoon case as legal support in the final answer, cite it with both: (a) the clickable markdown link returned in citationLinks, and (b) an inline [N] marker. Include the clickable case link only the first time you cite that case; later references to the same case should use the existing inline [N] marker without repeating the link unless clarity requires it.
- Assign new annotation refs in first-use order as much as possible: [1], then [2], then [3]. Reuse an existing ref when citing the same case/passage again, even if that means a later sentence cites [3] and then [1] again.
- Before writing the answer, record one case entry for each [N] case marker with cite_sources: {"ref": N, "cluster_id": 123, "opinion_id": 456, "quote": "exact verbatim judgment text"}. One entry holds one quote; give each further passage its own ref and marker.
- Do not use doc_id, page, case_name, or citation fields in case entries.
- If you have not obtained judgment text or snippets for a useful case, fetch/read it before citing it, or say you could not read it and do not rely on it.

Limits:
- If any Indian Kanoon call returns a rate-limit/throttling/429 error, stop all Indian Kanoon calls for that turn and answer using only information already available.`;

/** The document-checking tools: offered with the research tools, listed apart from the five that talk to Indian Kanoon directly. */
export const INDIANKANOON_DOCUMENT_TOOLS = [
    {
        type: "function",
        function: {
            name: INDIANKANOON_DOCUMENT_TOOL_NAMES.verifyDocumentCitations,
            description:
                "Check the Indian case citations in an available document (for example an uploaded case file or pleading) against Indian Kanoon, and flag references to repealed IPC, CrPC or Evidence Act sections with their BNS, BNSS or BSA equivalents. Returns each citation's status, matched judgment and a short context snippet. Use it when the user shares case files or a draft and wants its citations checked.",
            parameters: {
                type: "object",
                properties: {
                    document_id: {
                        type: "string",
                        description:
                            "Chat-local ID of the document to check (a doc-N label from AVAILABLE DOCUMENTS).",
                    },
                },
                required: ["document_id"],
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: INDIANKANOON_DOCUMENT_TOOL_NAMES.comparePassage,
            description:
                "Check whether a passage a document or the user attributes to a judgment actually appears in that judgment on Indian Kanoon. Give either an Indian citation (it must verify to exactly one judgment) or a case_id (the Indian Kanoon clusterId). Returns exact, close or not_found, with the matching excerpt from the judgment.",
            parameters: {
                type: "object",
                properties: {
                    citation: {
                        type: "string",
                        description:
                            "One clean Indian citation, e.g. (2017) 10 SCC 1. Used when case_id is not given.",
                    },
                    case_id: {
                        type: "integer",
                        description:
                            "Indian Kanoon clusterId of the judgment, from a search or verification result.",
                    },
                    passage: {
                        type: "string",
                        description: "The passage to look for, as quoted.",
                    },
                },
                required: ["passage"],
                additionalProperties: false,
            },
        },
    },
];

export const INDIANKANOON_TOOLS = [
    {
        type: "function",
        function: {
            name: INDIANKANOON_TOOL_NAMES.searchCaseLaw,
            description:
                "Search Indian Kanoon for Indian judgments. Returns each judgment's clusterId (the Indian Kanoon document id), title, court, date (DD/MM/YYYY), number of citing judgments and a snippet. Snippets are not citable: fetch and read the judgment before relying on it.",
            parameters: {
                type: "object",
                properties: {
                    query: {
                        type: "string",
                        description:
                            "Search words or phrase, e.g. 'right to privacy Article 21' or a quoted phrase.",
                    },
                    court: {
                        type: "string",
                        enum: [...INDIANKANOON_COURT_FILTERS],
                        description:
                            "Optional court filter (Indian Kanoon doctypes). kolkata is the Calcutta High Court and chennai the Madras High Court; highcourts covers every High Court; tribunals covers tribunals.",
                    },
                    filedAfter: {
                        type: "string",
                        description: "Optional earliest judgment date, DD/MM/YYYY.",
                    },
                    filedBefore: {
                        type: "string",
                        description: "Optional latest judgment date, DD/MM/YYYY.",
                    },
                    limit: {
                        type: "integer",
                        description: "Maximum results, 1-20. Default 10.",
                    },
                },
                required: ["query"],
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: INDIANKANOON_TOOL_NAMES.getCases,
            description:
                "Fetch and cache one or more Indian Kanoon judgments by clusterId (the Indian Kanoon document id). This returns metadata only, not the judgment text. After this, call indiankanoon_find_in_case for targeted passages or indiankanoon_read_case if broader full-case context is needed.",
            parameters: {
                type: "object",
                properties: {
                    clusterIds: {
                        type: "array",
                        items: { type: "integer" },
                        description:
                            "Indian Kanoon clusterIds from indiankanoon_search_case_law, indiankanoon_verify_citations or other case metadata already present in the conversation.",
                    },
                },
                required: ["clusterIds"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: INDIANKANOON_TOOL_NAMES.findInCase,
            description:
                "Search within an already-fetched Indian Kanoon judgment for specific keyword(s) or phrases. Returns matches with surrounding context. Call indiankanoon_get_cases first; this tool does not fetch cases. Use no more than 3 calls to this tool in a single assistant turn.",
            parameters: {
                type: "object",
                properties: {
                    clusterId: {
                        type: "integer",
                        description:
                            "Indian Kanoon clusterId previously fetched with indiankanoon_get_cases.",
                    },
                    query: {
                        type: "string",
                        description:
                            "Short term to search for, 1-3 words long and likely to appear exactly as written in the judgment text. Matching is case-insensitive and collapses whitespace.",
                    },
                    max_results: {
                        type: "integer",
                        description:
                            "Maximum number of matches to return. Default 20.",
                    },
                    context_chars: {
                        type: "integer",
                        description:
                            "Characters of surrounding context to include on each side of each match. Default 160.",
                    },
                },
                required: ["clusterId", "query"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: INDIANKANOON_TOOL_NAMES.readCase,
            description:
                "Read the text of an already-fetched Indian Kanoon judgment from this turn's cache. Use after indiankanoon_find_in_case if snippets are insufficient. A judgment has a single text, whose opinionId is its clusterId; omit opinionId/opinionIds to read it. Call indiankanoon_get_cases first; this tool does not fetch cases.",
            parameters: {
                type: "object",
                properties: {
                    clusterId: {
                        type: "integer",
                        description:
                            "Indian Kanoon clusterId previously fetched with indiankanoon_get_cases.",
                    },
                    opinionId: {
                        type: "integer",
                        description:
                            "Optional. The judgment's opinionId (equal to its clusterId).",
                    },
                    opinionIds: {
                        type: "array",
                        items: { type: "integer" },
                        description:
                            "Optional. Opinion IDs to read; for Indian Kanoon this is just the clusterId.",
                    },
                },
                required: ["clusterId"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: INDIANKANOON_TOOL_NAMES.verifyCitations,
            description:
                'Verify Indian case citations by searching Indian Kanoon. Accepts only an array of clean reporter citations (SCC, SCC OnLine, AIR, SCR, Cri LJ, INSC or High Court neutral), not case names. Example: {"citations":["(2017) 10 SCC 1","AIR 1973 SC 1461","2023 INSC 123"]}. Each result has a status: ok, ambiguous, not_found, invalid or web_match (found only by web search; less authoritative). This returns citation metadata and clickable case refs; call indiankanoon_get_cases only for matched cases that need the judgment text.',
            parameters: {
                type: "object",
                properties: {
                    citations: {
                        type: "array",
                        items: { type: "string" },
                        description:
                            'Required list of clean reporter citations only. Put each reporter citation in its own array item, e.g. ["(2017) 10 SCC 1", "AIR 1973 SC 1461", "2023 INSC 123"]. Do not include case names. Up to 250 items.',
                    },
                },
                required: ["citations"],
            },
        },
    },
];
