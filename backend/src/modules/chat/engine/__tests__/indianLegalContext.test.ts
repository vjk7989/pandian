import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSystemPrompt, EARLIER_TURNS_PROMPT, INDIAN_LEGAL_CONTEXT } from "../prompts";
import { buildWordChatSystemPrompt } from "../wordPrompt";
import { buildMessages } from "../contextBuilders";
import { INDIANKANOON_SYSTEM_PROMPT } from "../tools/indianKanoonTools";
import { MESSAGE_TIME_PROMPT } from "../../../../lib/userTime";

// The Indian jurisdiction block must reach every system prompt the chat and
// Word add-in can send, exactly once, without disturbing the functional
// sections around it.

const CONTEXT_HEADER = "INDIAN LEGAL CONTEXT:";

// Built from parts so this file never carries the retired names literally.
const OLD_PRODUCT_NAME = new RegExp(`\\b${"Mi"}${"ke"}\\b`, "i");
const OLD_CASE_LAW_CONNECTOR = new RegExp(`${"Court"}\\s*${"Listener"}`, "i");

const chatVariants: Array<[string, string]> = [
    ["chat, research on", buildSystemPrompt(true)],
    ["chat, research off", buildSystemPrompt(false)],
    ["chat, default", buildSystemPrompt()],
];

const wordVariants: Array<[string, string]> = [
    ["word, streamed <EDITS>", buildWordChatSystemPrompt(false)],
    ["word, client tools", buildWordChatSystemPrompt(true)],
    ["word, default", buildWordChatSystemPrompt()],
];

const allVariants = [...chatVariants, ...wordVariants];

function systemMessage(args: {
    extra?: string;
    research?: boolean;
    mode?: "append" | "replace";
    time?: boolean;
    recordForUser?: boolean;
}): string {
    const messages = buildMessages(
        [{ role: "user", content: "Hello" }],
        [{ doc_id: "doc-1", filename: "plaint.docx" }],
        args.extra,
        undefined,
        args.research ?? true,
        undefined,
        args.mode ?? "append",
        args.time
            ? { timeZone: "Asia/Kolkata", now: new Date("2026-12-05T06:30:00Z"), userSentAt: [null] }
            : undefined,
        args.recordForUser ?? false,
    ) as { role: string; content: string }[];
    expect(messages[0]?.role).toBe("system");
    return messages[0]!.content;
}

/** Every assembled system message the chat and Word routes can produce. */
const assembledVariants: Array<[string, string]> = [];
for (const research of [true, false]) {
    for (const extra of [undefined, "Project instructions: be brief."]) {
        for (const time of [false, true]) {
            for (const recordForUser of [false, true]) {
                assembledVariants.push([
                    `append research=${research} extra=${Boolean(extra)} time=${time} record=${recordForUser}`,
                    systemMessage({ research, extra, time, recordForUser }),
                ]);
            }
        }
    }
}
for (const clientTools of [false, true]) {
    for (const time of [false, true]) {
        assembledVariants.push([
            `replace word clientTools=${clientTools} time=${time}`,
            systemMessage({
                mode: "replace",
                extra: buildWordChatSystemPrompt(clientTools),
                research: false,
                time,
            }),
        ]);
    }
}

function countOf(haystack: string, needle: string): number {
    return haystack.split(needle).length - 1;
}

describe("INDIAN_LEGAL_CONTEXT block (AC1)", () => {
    it("states India as the default jurisdiction", () => {
        expect(INDIAN_LEGAL_CONTEXT).toContain("Assume Indian law and Indian courts unless the user says otherwise");
    });

    it("describes the court hierarchy and Art. 141", () => {
        expect(INDIAN_LEGAL_CONTEXT).toContain("Supreme Court");
        expect(INDIAN_LEGAL_CONTEXT).toContain("High Courts");
        expect(INDIAN_LEGAL_CONTEXT).toContain("Art. 141");
    });

    it("names the Constitution of India explicitly", () => {
        // AC1 lists "Constitution" alongside the hierarchy and Art. 141.
        expect(INDIAN_LEGAL_CONTEXT).toMatch(/Constitution/);
    });

    it("covers BNS/BNSS/BSA from 01/07/2024 with the old IPC/CrPC/Evidence Act numbers", () => {
        for (const term of ["BNS", "BNSS", "BSA", "IPC", "CrPC", "Evidence Act", "01/07/2024"]) {
            expect(INDIAN_LEGAL_CONTEXT).toContain(term);
        }
        expect(INDIAN_LEGAL_CONTEXT).toContain("give both the new and the old section number");
    });

    it("lists Indian citation styles and forbids invented citations", () => {
        for (const style of ["SCC", "AIR", "INSC"]) {
            expect(INDIAN_LEGAL_CONTEXT).toContain(style);
        }
        expect(INDIAN_LEGAL_CONTEXT).toContain("Never invent a citation");
    });

    it("covers Indian usage, the Limitation Act, DD/MM/YYYY and rupees in lakh/crore", () => {
        expect(INDIAN_LEGAL_CONTEXT).toContain("advocate");
        expect(INDIAN_LEGAL_CONTEXT).toContain("Limitation Act, 1963");
        expect(INDIAN_LEGAL_CONTEXT).toContain("DD/MM/YYYY");
        expect(INDIAN_LEGAL_CONTEXT).toContain("₹");
        expect(INDIAN_LEGAL_CONTEXT).toContain("lakh");
        expect(INDIAN_LEGAL_CONTEXT).toContain("crore");
    });

    it("is a non-empty block that starts with its header", () => {
        expect(INDIAN_LEGAL_CONTEXT.trim().length).toBeGreaterThan(CONTEXT_HEADER.length);
        expect(INDIAN_LEGAL_CONTEXT.startsWith(CONTEXT_HEADER)).toBe(true);
    });
});

describe("every prompt variant carries the block exactly once (AC1, AC4)", () => {
    it.each(allVariants)("%s contains the full block verbatim, once", (_name, prompt) => {
        expect(prompt).toContain(INDIAN_LEGAL_CONTEXT);
        expect(countOf(prompt, CONTEXT_HEADER)).toBe(1);
        expect(countOf(prompt, INDIAN_LEGAL_CONTEXT)).toBe(1);
    });

    it.each(assembledVariants)("assembled system message (%s) contains the block once", (_name, content) => {
        expect(content).toContain(INDIAN_LEGAL_CONTEXT);
        expect(countOf(content, CONTEXT_HEADER)).toBe(1);
    });

    it("places the block after the identity line and before the first functional section", () => {
        for (const [, prompt] of chatVariants) {
            const identity = prompt.indexOf("You are Pandian");
            const ctx = prompt.indexOf(CONTEXT_HEADER);
            const core = prompt.indexOf("CORE RULES:");
            expect(identity).toBe(0);
            expect(identity).toBeLessThan(ctx);
            expect(ctx).toBeLessThan(core);
        }
        for (const [, prompt] of wordVariants) {
            const identity = prompt.indexOf("You are Pandian");
            const ctx = prompt.indexOf(CONTEXT_HEADER);
            const workflows = prompt.indexOf("WORKFLOWS AND DOCUMENTS");
            expect(identity).toBe(0);
            expect(identity).toBeLessThan(ctx);
            expect(ctx).toBeLessThan(workflows);
        }
    });

    it("keeps the block a separate paragraph, not glued to its neighbours", () => {
        for (const [, prompt] of allVariants) {
            const start = prompt.indexOf(INDIAN_LEGAL_CONTEXT);
            const end = start + INDIAN_LEGAL_CONTEXT.length;
            expect(prompt.slice(start - 2, start)).toBe("\n\n");
            expect(prompt.slice(end, end + 2)).toBe("\n\n");
        }
    });

    it("defines the block in prompts.ts only; wordPrompt.ts imports it", () => {
        const engineDir = join(__dirname, "..");
        const promptsSrc = readFileSync(join(engineDir, "prompts.ts"), "utf8");
        const wordSrc = readFileSync(join(engineDir, "wordPrompt.ts"), "utf8");
        const kanoonSrc = readFileSync(join(engineDir, "tools", "indianKanoonTools.ts"), "utf8");
        expect(countOf(promptsSrc, CONTEXT_HEADER)).toBe(1);
        expect(countOf(wordSrc, CONTEXT_HEADER)).toBe(0);
        expect(countOf(kanoonSrc, CONTEXT_HEADER)).toBe(0);
        expect(wordSrc).toMatch(/import\s*\{[^}]*\bINDIAN_LEGAL_CONTEXT\b[^}]*\}\s*from\s*"\.\/prompts"/);
        // A distinctive sentence from the block must not be pasted elsewhere.
        const probe = "Art. 141 makes Supreme Court law binding";
        expect(countOf(wordSrc, probe)).toBe(0);
        expect(countOf(kanoonSrc, probe)).toBe(0);
    });
});

describe("no US framing remains (AC2)", () => {
    it.each(allVariants)("%s has no US case law, Bluebook or US-default framing", (_name, prompt) => {
        expect(prompt).not.toMatch(/US CASE LAW/i);
        expect(prompt).not.toMatch(/US[- ]law/i);
        expect(prompt).not.toMatch(/Bluebook/i);
        expect(prompt).not.toMatch(/United States/i);
        expect(prompt).not.toMatch(/\bfederal (?:law|court)/i);
    });

    it("the case-law research section has no US reporter examples", () => {
        // The verify-citations example should use Indian citations, not
        // US Reports such as "467 U.S. 837".
        expect(INDIANKANOON_SYSTEM_PROMPT).not.toMatch(/\bU\.S\.\s*\d/);
    });
});

describe("functional sections are intact (AC3)", () => {
    // Section headers as they stood before the jurisdiction change (HEAD).
    const CHAT_SECTIONS_BEFORE_RESEARCH = [
        "CORE RULES:",
        "RESPONSE FORMATTING:",
        "WORKFLOWS:",
        "LIBRARY TEMPLATES:",
        "DOCUMENT CITATIONS:",
        "DOCX GENERATION:",
        "DOCUMENT EDITING:",
    ];
    const CHAT_SECTIONS_AFTER_RESEARCH = [
        "DOCUMENT NAMES IN PROSE:",
        "REASONING TRACE SAFETY:",
        "UNTRUSTED CONTENT POLICY:",
        "WORKFLOW INSTRUCTIONS POLICY:",
        "USER CUSTOM INSTRUCTIONS POLICY:",
        "GENERAL GUIDANCE:",
    ];

    function expectInOrder(prompt: string, headers: string[]) {
        let last = -1;
        for (const header of headers) {
            const idx = prompt.indexOf(header);
            expect(idx, header).toBeGreaterThan(last);
            last = idx;
        }
    }

    it("chat with research keeps every section, in order, with research spliced in", () => {
        expectInOrder(buildSystemPrompt(true), [
            CONTEXT_HEADER,
            ...CHAT_SECTIONS_BEFORE_RESEARCH,
            "CASE LAW RESEARCH:",
            ...CHAT_SECTIONS_AFTER_RESEARCH,
        ]);
    });

    it("chat without research keeps every other section, in order", () => {
        const prompt = buildSystemPrompt(false);
        expectInOrder(prompt, [
            CONTEXT_HEADER,
            ...CHAT_SECTIONS_BEFORE_RESEARCH,
            ...CHAT_SECTIONS_AFTER_RESEARCH,
        ]);
        expect(prompt).not.toContain("CASE LAW RESEARCH:");
    });

    it("research on and off differ only by the research section", () => {
        const on = buildSystemPrompt(true);
        const off = buildSystemPrompt(false);
        expect(on.replace(`${INDIANKANOON_SYSTEM_PROMPT}\n`, "")).toBe(off);
    });

    it("the research section keeps its tool workflow, citation and rate-limit rules", () => {
        for (const rule of [
            "indiankanoon_verify_citations",
            "indiankanoon_get_cases",
            "indiankanoon_find_in_case",
            "indiankanoon_read_case",
            "Never pass case names to this tool.",
            "maximum 3 searches per assistant turn",
            "Do not cite cases based only on memory",
            "stop all Indian Kanoon calls for that turn",
        ]) {
            expect(INDIANKANOON_SYSTEM_PROMPT).toContain(rule);
        }
    });

    it("Word streamed variant keeps its sections, in order", () => {
        const prompt = buildWordChatSystemPrompt(false);
        expectInOrder(prompt, [
            CONTEXT_HEADER,
            "WORKFLOWS AND DOCUMENTS",
            "SECURITY AND USER-FACING OUTPUT",
            "ACTIVE WORD DOCUMENT EDITS",
            "ACTIVE DOCUMENT CITATIONS",
        ]);
        expect(prompt).toContain("<EDITS>");
        expect(prompt).not.toContain("apply_word_edits");
    });

    it("Word client-tools variant keeps its sections, in order", () => {
        const prompt = buildWordChatSystemPrompt(true);
        expectInOrder(prompt, [
            CONTEXT_HEADER,
            "WORKFLOWS AND DOCUMENTS",
            "SECURITY AND USER-FACING OUTPUT",
            "ACTIVE WORD DOCUMENT EDITS",
            "ACTIVE DOCUMENT CITATIONS",
        ]);
        expect(prompt).toContain("apply_word_edits");
    });

    it("both Word variants share one preamble up to their edit sections", () => {
        const streamed = buildWordChatSystemPrompt(false);
        const tools = buildWordChatSystemPrompt(true);
        const cut = (p: string) => p.slice(0, p.indexOf("SECURITY AND USER-FACING OUTPUT"));
        expect(cut(streamed)).toBe(cut(tools));
        expect(cut(streamed)).toContain(INDIAN_LEGAL_CONTEXT);
    });

    it("optional appended sections follow the base prompt and do not repeat the block", () => {
        const content = systemMessage({ extra: "Project instructions: be brief.", time: true, recordForUser: true });
        expect(content.startsWith(buildSystemPrompt(true))).toBe(true);
        expectInOrder(content, [
            CONTEXT_HEADER,
            "GENERAL GUIDANCE:",
            EARLIER_TURNS_PROMPT,
            "Project instructions: be brief.",
            MESSAGE_TIME_PROMPT,
        ]);
    });

    it("replace mode with a blank extra yields no context block (only the caller's prompt is used)", () => {
        // Edge: replace mode is how Word supplies its prompt; an empty
        // replacement must not silently fall back to the chat prompt.
        const content = systemMessage({ mode: "replace", extra: "   " });
        expect(content).not.toContain(CONTEXT_HEADER);
    });
});

describe("product name (AC5)", () => {
    it.each(allVariants)("%s introduces itself as Pandian", (_name, prompt) => {
        expect(prompt.startsWith("You are Pandian, ")).toBe(true);
    });

    it.each([...allVariants, ["context block", INDIAN_LEGAL_CONTEXT] as [string, string]])(
        "%s never mentions the old product name or case-law connector",
        (_name, prompt) => {
            expect(prompt).not.toMatch(OLD_PRODUCT_NAME);
            expect(prompt).not.toMatch(OLD_CASE_LAW_CONNECTOR);
        },
    );

    it.each(assembledVariants)("assembled system message (%s) never mentions the old product name", (_name, content) => {
        expect(content).not.toMatch(OLD_PRODUCT_NAME);
    });
});
