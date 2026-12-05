import { render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentTitleRow } from "./DocumentTitleRow";
import type { PanelDocument } from "./types";

// Pretend the browser is en-US so a locale-less formatter would show
// month-first even on a machine whose default locale is already en-IN.
const RealDateTimeFormat = Intl.DateTimeFormat;
const originalTz = process.env.TZ;

beforeEach(() => {
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (
        locales?: Intl.LocalesArgument,
        options?: Intl.DateTimeFormatOptions,
    ) {
        return new RealDateTimeFormat(locales ?? "en-US", options);
    } as unknown as typeof Intl.DateTimeFormat);
    // The metadata date is formatted in UTC; a zone east of UTC would move
    // a late-evening UTC time to the next day if that ever changed.
    process.env.TZ = "Asia/Kolkata";
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
});

function renderMetadata(value: string, format?: "date") {
    render(
        <DocumentTitleRow
            document={
                {
                    document_id: "case:1",
                    title: "Example v Example",
                    type: "case",
                    metadata: [{ label: "Date", value, ...(format ? { format } : {}) }],
                } as unknown as PanelDocument
            }
            isReloading={false}
        />,
    );
}

describe("DocumentTitleRow date metadata", () => {
    it("renders 2026-12-05 as 5 December 2026", () => {
        renderMetadata("2026-12-05", "date");
        expect(screen.getByText("Date: 5 December 2026")).toBeInTheDocument();
    });

    it("reads 2026-03-04 as 4 March, not 3 April", () => {
        renderMetadata("2026-03-04", "date");
        expect(screen.getByText("Date: 4 March 2026")).toBeInTheDocument();
        expect(screen.queryByText(/April/)).not.toBeInTheDocument();
    });

    it("keeps a UTC timestamp near midnight on its UTC day in any viewer zone", () => {
        // 23:30 UTC on 4 March is already 5 March in India; the row pins UTC.
        renderMetadata("2026-03-04T23:30:00Z", "date");
        expect(screen.getByText("Date: 4 March 2026")).toBeInTheDocument();
    });

    it("converts an offset timestamp to its UTC day", () => {
        // 00:30 IST on 4 March is 19:00 UTC on 3 March.
        renderMetadata("2026-03-04T00:30:00+05:30", "date");
        expect(screen.getByText("Date: 3 March 2026")).toBeInTheDocument();
    });

    it("shows the raw value when a date cannot be parsed", () => {
        renderMetadata("Hilary term", "date");
        expect(screen.getByText("Date: Hilary term")).toBeInTheDocument();
    });

    it("shows an empty date value as empty, not Invalid Date", () => {
        renderMetadata("", "date");
        expect(screen.queryByText(/Invalid Date/)).not.toBeInTheDocument();
        expect(screen.getByText(/^Date:/)).toBeInTheDocument();
    });

    it("leaves a value without the date format untouched", () => {
        renderMetadata("2026-03-04");
        expect(screen.getByText("Date: 2026-03-04")).toBeInTheDocument();
    });
});
