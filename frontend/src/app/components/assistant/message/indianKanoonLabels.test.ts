import { describe, expect, it } from "vitest";
import {
    caseDetailLine,
    citationStatusLabel,
    formatCaseDate,
    passageMatchLabel,
} from "./eventUtils";

describe("Indian Kanoon labels", () => {
    it("words every verification status as plain text", () => {
        expect(citationStatusLabel("ok")).toBe("Verified");
        expect(citationStatusLabel("ambiguous")).toMatch(/^Ambiguous/);
        expect(citationStatusLabel("not_found")).toBe("Not found");
        expect(citationStatusLabel("invalid")).toBe("Not an Indian citation");
        expect(citationStatusLabel("web_match")).toMatch(/less authoritative/);
    });

    it("words every passage comparison", () => {
        expect(passageMatchLabel("exact")).toBe("Exact match");
        expect(passageMatchLabel("close")).toBe("Close match");
        expect(passageMatchLabel("not_found")).toMatch(/^Not found/);
    });

    it("writes dates day-first", () => {
        expect(formatCaseDate("2017-08-24")).toBe("24/08/2017");
        expect(formatCaseDate("2017-08-24T00:00:00Z")).toBe("24/08/2017");
        expect(formatCaseDate("24/08/2017")).toBe("24/08/2017");
        expect(formatCaseDate(null)).toBeNull();
    });

    it("joins the court, date and citation count", () => {
        expect(
            caseDetailLine({ court: "Supreme Court of India", date: "24/08/2017", citationCount: 1 }),
        ).toBe("Supreme Court of India · 24/08/2017 · Cited 1 time");
        expect(caseDetailLine({ court: null, date: null, citationCount: null })).toBeNull();
    });
});
