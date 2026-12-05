
export type { IndianKanoonToolEvent } from "@pandian/contracts";

export type { CaseCitationEvent } from "@pandian/contracts";

export const INDIANKANOON_TOOL_NAMES = {
    searchCaseLaw: "indiankanoon_search_case_law",
    getCases: "indiankanoon_get_cases",
    findInCase: "indiankanoon_find_in_case",
    readCase: "indiankanoon_read_case",
    verifyCitations: "indiankanoon_verify_citations",
} as const;

export const INDIANKANOON_SYSTEM_PROMPT = `CASE LAW RESEARCH:
Use Indian Kanoon when answering questions that require case law.

Workflow:
1. If you have reporter citations, verify them with indiankanoon_verify_citations using only clean citations: {"citations":["(2017) 10 SCC 1","AIR 1973 SC 1461"]}. Never pass case names to this tool.
2. Fetch matched clusters with indiankanoon_get_cases.
3. Get cite-worthy text from the fetched cases with indiankanoon_find_in_case. Use short 1-3 word searches, maximum 3 searches per assistant turn.
4. If snippets are not enough, read only the necessary opinion(s) with indiankanoon_read_case. For multi-opinion cases, choose the specific opinion_id/opinionIds needed; do not read all opinions by default.

Citation rules:
- Final case citations must be based on opinion text or passage snippets supplied in this turn. Do not cite cases based only on memory, metadata, search results, citationLinks, or verification results.
- If you mention an Indian Kanoon case as legal support in the final answer, cite it with both: (a) the clickable markdown link returned in citationLinks, and (b) an inline [N] marker. Include the clickable case link only the first time you cite that case; later references to the same case should use the existing inline [N] marker without repeating the link unless clarity requires it.
- Assign new annotation refs in first-use order as much as possible: [1], then [2], then [3]. Reuse an existing ref when citing the same case/passage again, even if that means a later sentence cites [3] and then [1] again.
- Before writing the answer, record one case entry for each [N] case marker with cite_sources: {"ref": N, "cluster_id": 123, "opinion_id": 456, "quote": "exact verbatim opinion text"}. One entry holds one quote; give each further passage its own ref and marker.
- Do not use doc_id, page, case_name, or citation fields in case entries.
- If you have not obtained opinion text or snippets for a useful case, fetch/read it before citing it, or say you could not read it and do not rely on it.

Limits:
- If any Indian Kanoon call returns a rate-limit/throttling/429 error, stop all Indian Kanoon calls for that turn and answer using only information already available.`;

export const INDIANKANOON_TOOLS = [
    {
        type: "function",
        function: {
            name: INDIANKANOON_TOOL_NAMES.getCases,
            description:
                "Fetch and cache one or more Indian Kanoon case clusters and their opinions by cluster ID. This returns metadata/counts only, not full opinion text. After this, call indiankanoon_find_in_case for targeted passages or indiankanoon_read_case if broader full-case context is needed.",
            parameters: {
                type: "object",
                properties: {
                    clusterIds: {
                        type: "array",
                        items: { type: "integer" },
                        description:
                            "Indian Kanoon cluster IDs from indiankanoon_verify_citations or other case metadata already present in the conversation.",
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
                "Search within an already-fetched Indian Kanoon case cluster for specific keyword(s) or phrases. Returns matches with surrounding opinion context. Call indiankanoon_get_cases first; this tool does not fetch cases. Use no more than 3 calls to this tool in a single assistant turn.",
            parameters: {
                type: "object",
                properties: {
                    clusterId: {
                        type: "integer",
                        description:
                            "Indian Kanoon cluster ID previously fetched with indiankanoon_get_cases.",
                    },
                    query: {
                        type: "string",
                        description:
                            "Short term to search for, 1-3 words long and likely to appear exactly as written in the opinion text. Matching is case-insensitive and collapses whitespace.",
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
                "Read selected opinion text from an already-fetched Indian Kanoon case cluster in this turn's cache. Use after indiankanoon_find_in_case if snippets are insufficient. If the case has multiple opinions, pass only the opinionId/opinionIds needed. Call indiankanoon_get_cases first; this tool does not fetch cases.",
            parameters: {
                type: "object",
                properties: {
                    clusterId: {
                        type: "integer",
                        description:
                            "Indian Kanoon cluster ID previously fetched with indiankanoon_get_cases.",
                    },
                    opinionId: {
                        type: "integer",
                        description:
                            "Specific opinion ID to read. Use when one opinion is enough.",
                    },
                    opinionIds: {
                        type: "array",
                        items: { type: "integer" },
                        description:
                            "Specific opinion IDs to read. Use the smallest set needed; do not read all opinions unless the question requires it.",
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
                'Verify legal case citations using Indian Kanoon\'s citation lookup. Accepts only an array of clean reporter citations, not case names. Example: {"citations":["(2017) 10 SCC 1","AIR 1973 SC 1461"]}. This returns citation metadata and clickable case refs; call indiankanoon_get_cases only for matched cases that need full opinion text.',
            parameters: {
                type: "object",
                properties: {
                    citations: {
                        type: "array",
                        items: { type: "string" },
                        description:
                            'Required list of clean reporter citations only. Put each reporter citation in its own array item, e.g. ["(2017) 10 SCC 1", "AIR 1973 SC 1461"]. Do not include case names. Up to 250 items.',
                    },
                },
                required: ["citations"],
            },
        },
    },
];
