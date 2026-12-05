import { describe, expect, it } from "vitest";

import { textLayerNotice, textLayerWarning } from "./textLayerWarning";

describe("textLayerWarning", () => {
    it("says nothing for PDFs with text, non-PDFs and unmeasured versions", () => {
        expect(textLayerWarning(12, 0)).toBeNull();
        expect(textLayerWarning(null, null)).toBeNull();
        expect(textLayerWarning(12, undefined)).toBeNull();
    });

    it("flags a fully scanned PDF", () => {
        expect(textLayerWarning(3, 3)).toMatch(/^No text layer: this PDF looks scanned/);
    });

    it("names the share of pages for a partly scanned PDF", () => {
        expect(textLayerWarning(12, 5)).toBe(
            "5 of 12 pages have no text layer (likely scanned), so the assistant cannot read them.",
        );
    });

    it("uses the singular for one page", () => {
        expect(textLayerWarning(12, 1)).toBe(
            "1 of 12 pages has no text layer (likely scanned), so the assistant cannot read it.",
        );
    });
});

describe("textLayerNotice", () => {
    it("says nothing when every page has text or the count is unknown", () => {
        expect(textLayerNotice(12, 0)).toBeNull();
        expect(textLayerNotice(null, null)).toBeNull();
    });

    it("gives a short title and the reason for a fully scanned PDF", () => {
        expect(textLayerNotice(3, 3)).toEqual({
            title: "No text layer",
            message:
                "This PDF looks scanned, so the assistant cannot read it. Run OCR on it and upload it again.",
        });
    });

    it("names the share of pages for a partly scanned PDF", () => {
        expect(textLayerNotice(12, 5)).toEqual({
            title: "Some pages have no text layer",
            message: "5 of 12 pages look scanned, so the assistant cannot read them.",
        });
        expect(textLayerNotice(12, 1)).toEqual({
            title: "A page has no text layer",
            message: "1 of 12 pages looks scanned, so the assistant cannot read it.",
        });
    });
});

describe("textLayerWarning and textLayerNotice without a page count", () => {
    it("counts the textless pages alone when the page total was never measured", () => {
        expect(textLayerWarning(null, 1)).toBe(
            "1 page has no text layer (likely scanned), so the assistant cannot read it.",
        );
        expect(textLayerWarning(undefined, 4)).toBe(
            "4 pages have no text layer (likely scanned), so the assistant cannot read them.",
        );
        expect(textLayerNotice(null, 1)).toEqual({
            title: "A page has no text layer",
            message: "1 page looks scanned, so the assistant cannot read it.",
        });
        expect(textLayerNotice(undefined, 4)).toEqual({
            title: "Some pages have no text layer",
            message: "4 pages look scanned, so the assistant cannot read them.",
        });
    });

    it("never calls an unknown total fully scanned, and ignores a negative count", () => {
        expect(textLayerWarning(null, 200)).not.toMatch(/^No text layer/);
        expect(textLayerNotice(null, 200)?.title).toBe("Some pages have no text layer");
        expect(textLayerWarning(5, -1)).toBeNull();
        expect(textLayerNotice(5, -1)).toBeNull();
    });

    it("treats more textless pages than pages as fully scanned (boundary above the total)", () => {
        expect(textLayerWarning(2, 3)).toMatch(/^No text layer/);
        expect(textLayerNotice(2, 3)?.title).toBe("No text layer");
        expect(textLayerWarning(3, 2)).toBe(
            "2 of 3 pages have no text layer (likely scanned), so the assistant cannot read them.",
        );
    });
});
