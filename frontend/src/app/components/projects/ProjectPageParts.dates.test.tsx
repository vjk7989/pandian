import { render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentVersion } from "@/app/lib/pandianApi";
import { DocVersionHistory, formatDate } from "./ProjectPageParts";

// Pretend the browser is en-US so a locale-less call would show month-first
// even on a machine whose default locale is already en-IN.
const realDate = Date.prototype.toLocaleDateString;
const realString = Date.prototype.toLocaleString;
const originalTz = process.env.TZ;

beforeEach(() => {
    vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (
        this: Date,
        locales?: Intl.LocalesArgument,
        options?: Intl.DateTimeFormatOptions,
    ) {
        return realDate.call(this, locales ?? "en-US", options);
    });
    vi.spyOn(Date.prototype, "toLocaleString").mockImplementation(function (
        this: Date,
        locales?: Intl.LocalesArgument,
        options?: Intl.DateTimeFormatOptions,
    ) {
        return realString.call(this, locales ?? "en-US", options);
    });
    process.env.TZ = "Asia/Kolkata";
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
});

const normal = (s: string | null) => (s ?? "").replace(/\s+/g, " ");

describe("formatDate (document and folder table date cells)", () => {
    it("renders 2026-12-05 as 5 Dec 2026", () => {
        expect(formatDate("2026-12-05T06:30:00Z")).toBe("5 Dec 2026");
    });

    it("reads 2026-03-04 as 4 March, not 3 April", () => {
        expect(formatDate("2026-03-04T06:30:00Z")).toBe("4 Mar 2026");
    });

    it("uses the viewer's local day for a UTC time near midnight", () => {
        // 18:30 UTC on 3 March is 00:00 IST on 4 March.
        expect(formatDate("2026-03-03T18:30:00Z")).toBe("4 Mar 2026");
        expect(formatDate("2026-03-03T18:29:59Z")).toBe("3 Mar 2026");
        process.env.TZ = "America/New_York";
        expect(formatDate("2026-03-04T02:00:00Z")).toBe("3 Mar 2026");
    });

    it("treats a date-only ISO string as UTC midnight, as Date does", () => {
        // "2026-03-04" parses as UTC; in India that is still 4 March.
        expect(formatDate("2026-03-04")).toBe("4 Mar 2026");
    });

    it("keeps the existing 'Invalid Date' output for an unparseable value", () => {
        expect(formatDate("not a date")).toBe("Invalid Date");
        expect(formatDate("")).toBe("Invalid Date");
    });
});

function version(overrides: Partial<DocumentVersion>): DocumentVersion {
    return {
        id: "v1",
        version_number: 1,
        source: "upload",
        created_at: "2026-03-04T06:30:00Z",
        filename: "Agreement.docx",
        file_type: "docx",
        ...overrides,
    };
}

function renderHistory(versions: DocumentVersion[]) {
    return render(
        <DocVersionHistory
            docId="doc-1"
            filename="Agreement.docx"
            activeVersionNumber={2}
            currentVersionId="current"
            loading={false}
            versions={versions}
            onDownloadVersion={vi.fn()}
        />,
    );
}

describe("DocVersionHistory version date cell", () => {
    // The row computes a date-and-time label but only uses it to decide
    // whether to show a date; the cell itself renders formatDate (date only).
    it("shows the day-first date", () => {
        renderHistory([version({})]);
        expect(screen.getByText("4 Mar 2026")).toBeInTheDocument();
        expect(screen.queryByText(/Mar 4/)).not.toBeInTheDocument();
    });

    it("shows a dash, not Invalid Date, for an unparseable created_at", () => {
        const { container } = renderHistory([version({ created_at: "garbage" })]);
        expect(normal(container.textContent)).not.toContain("Invalid Date");
        expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    });
});
