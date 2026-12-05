import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ verify: vi.fn() }));
vi.mock("../../../../lib/indiankanoon", async (original) => ({
    ...(await original<typeof import("../../../../lib/indiankanoon")>()),
    verifyIndianKanoonCitations: mocks.verify,
}));

import { runToolCalls } from "../tools/toolDispatcher";
import { INDIANKANOON_TOOL_NAMES } from "../tools/indianKanoonTools";
import {
    indianKanoonFetchedCaseMetadata,
    upsertIndianKanoonCases,
} from "../tools/indianKanoonTurnState";

const row = (status: string, ids: number[], message: string | null = null) => ({
    citation: `cite-${status}`,
    status,
    message,
    clusters: ids.map((id) => ({ id })),
});
const link = (id: number) => ({
    clusterId: id,
    citation: `c${id}`,
    caseName: `Case ${id}`,
    court: "Supreme Court of India",
    dateFiled: "2017-08-24",
    pdfUrl: null,
    url: `https://indiankanoon.org/doc/${id}/`,
    markdown: `[Case ${id}](https://indiankanoon.org/doc/${id}/)`,
});

async function run() {
    const written: string[] = [];
    const out = await runToolCalls(
        [
            {
                id: "v1",
                function: {
                    name: INDIANKANOON_TOOL_NAMES.verifyCitations,
                    arguments: JSON.stringify({ citations: ["x"] }),
                },
            },
        ],
        new Map(),
        "user-1",
        {} as never,
        (chunk) => void written.push(chunk),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { indiankanoon: "t" } as never,
    );
    const events = written
        .filter((w) => w.includes("\"type\":\"indiankanoon_verify_citations\""))
        .map((w) => JSON.parse(w.replace(/^data: /, "")));
    return { out, events };
}

describe("verify statuses reach the model and the event", () => {
    it("counts only ok and web_match rows as matches, and shows each status with its text", async () => {
        mocks.verify.mockResolvedValue({
            citationsSubmitted: 5,
            source: "web_search",
            citationLinks: [link(1), link(5)],
            results: [
                row("ok", [1], "Verified on Indian Kanoon. Read the judgment before relying on it."),
                row("ambiguous", [2, 3], "More than one document may match this citation; confirm the right one."),
                row("not_found", [], "No Indian Kanoon document matched this citation. Treat it as unverified."),
                row("invalid", [], "Not a recognised Indian citation (SCC, SCC OnLine, AIR, SCR, Cri LJ, INSC or High Court neutral citation)."),
                row("web_match", [5], "Found by web search of indiankanoon.org; less authoritative than the Indian Kanoon API."),
            ],
        });
        const { out, events } = await run();
        const content = (out.toolResults as { content: string }[])[0].content;
        for (const status of ["ok", "ambiguous", "not_found", "invalid", "web_match"]) {
            expect(content).toContain(`"status":"${status}"`);
        }
        expect(content).toContain("less authoritative");
        expect(content).toContain("Treat it as unverified");
        expect(events[0]).toMatchObject({ citation_count: 1, match_count: 2 });
    });
});

describe("turn state shaping for Indian Kanoon", () => {
    it("carries the court and shows the date day-first to the model", () => {
        const state = { casesByClusterId: new Map() };
        const [record] = upsertIndianKanoonCases(state, [
            {
                clusterId: 7,
                caseName: "A v B",
                court: "Delhi High Court",
                dateFiled: "2019-03-04",
                citations: ["(2017) 10 SCC 1"],
            },
        ]);
        const meta = indianKanoonFetchedCaseMetadata(record, 1);
        expect(meta).toMatchObject({
            cluster_id: 7,
            court: "Delhi High Court",
            dateFiled: "04/03/2019",
        });
        expect(JSON.stringify(meta)).not.toMatch(/per_curiam|joined_by/);
    });
});
