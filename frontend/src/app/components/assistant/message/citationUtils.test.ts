import { describe, expect, it } from "vitest";
import {
    INTERNAL_CASE_HREF_PATTERN,
    internalCaseHref,
    preprocessCitations,
} from "./citationUtils";

const cited = (...refs: number[]) => refs.map((ref) => ({ ref }));

describe("preprocessCitations", () => {
    it("turns each cited marker into a citation token", () => {
        const targets: { ref: number }[] = [];
        expect(preprocessCitations("A [1]. B [1, 2].", cited(1, 2), targets)).toBe(
            "A `§0§`​. B `§1§`​`§2§`​.",
        );
        expect(targets.map((target) => target.ref)).toEqual([1, 1, 2]);
    });

    it("leaves a group with no cited ref as written", () => {
        const targets: { ref: number }[] = [];
        expect(preprocessCitations("As held at [45] and [12, 13].", cited(1), targets)).toBe(
            "As held at [45] and [12, 13].",
        );
        expect(targets).toEqual([]);
    });

    it("keeps an uncited ref of a partly cited group as text in its place", () => {
        const targets: { ref: number }[] = [];
        expect(preprocessCitations("See [45, 1, 46].", cited(1), targets)).toBe(
            "See [45]`§0§`​[46].",
        );
        expect(targets.map((target) => target.ref)).toEqual([1]);
    });
});

describe("internalCaseHref", () => {
    it("emits only the ik-case scheme", () => {
        expect(internalCaseHref(1234)).toBe("ik-case-1234");
        expect(internalCaseHref("ik-case-1234")).toBe("ik-case-1234");
    });

    it("reads an older saved chat's us-case link as the same case", () => {
        expect(internalCaseHref("us-case-1234")).toBe("ik-case-1234");
        expect(INTERNAL_CASE_HREF_PATTERN.test("us-case-1234")).toBe(true);
        expect(INTERNAL_CASE_HREF_PATTERN.test("ik-case-1234")).toBe(true);
    });

    it("refuses anything else", () => {
        for (const value of ["case-1", "ik-case-", "ik-case-1x", "https://indiankanoon.org/doc/1/", "", null, undefined]) {
            expect(internalCaseHref(value)).toBeNull();
        }
    });
});
