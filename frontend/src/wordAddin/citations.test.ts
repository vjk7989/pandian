import { describe, expect, it } from "vitest";
import { projectCitationMarkdown } from "../../../word-addin/src/taskpane/lib/citations";

const citations = [
    { ref: 1, quote: "first" },
    { ref: 2, quote: "second" },
];
const one = String.raw`[\[1\]](#pandian-cite:first)`;
const two = String.raw`[\[2\]](#pandian-cite:second)`;

describe("projectCitationMarkdown", () => {
    it.each([
        ["side by side", "Claim [1][2].", `Claim ${one}${two}.`],
        ["grouped", "Claim [1, 2].", `Claim ${one}${two}.`],
        ["partly cited", "Claim [1, 9].", `Claim ${one}[9].`],
    ])("links each marker to its own quote: %s", (_, prose, expected) => {
        expect(projectCitationMarkdown(prose, citations)).toBe(expected);
    });

    it("leaves a group no citation backs as written", () => {
        expect(projectCitationMarkdown("See [8, 9].", citations)).toBe("See [8, 9].");
    });
});
