import { describe, expect, it } from "vitest";
import type { PanelDocument } from "@/app/components/shared/types";
import type { DocumentVersion } from "./pandianApi";
import { panelDocumentAtVersion } from "./panelDocumentAtVersion";

const document = {
    document_id: "doc-1",
    title: "Lease.docx",
    type: "docx",
    metadata: [],
    version_id: "ver-2",
    version_number: 2,
    quote: "the tenant shall",
} as unknown as PanelDocument;

const version = (overrides: Partial<DocumentVersion>): DocumentVersion => ({
    id: "ver-1",
    version_number: 1,
    source: "upload",
    created_at: "2026-01-01T00:00:00Z",
    filename: null,
    ...overrides,
});

describe("panelDocumentAtVersion", () => {
    it("shows the selected version's own filename and type, and drops the quote", () => {
        const next = panelDocumentAtVersion(
            document,
            version({ filename: "Lease (signed).pdf", file_type: "application/pdf" }),
        );
        expect(next).toMatchObject({
            document_id: "doc-1",
            title: "Lease (signed).pdf",
            type: "pdf",
            version_id: "ver-1",
            version_number: 1,
        });
        expect(next.quote).toBeUndefined();
    });

    it("keeps the document's title, and derives the type from it, for a version without a filename", () => {
        const next = panelDocumentAtVersion(document, version({ filename: null }));
        expect(next.title).toBe("Lease.docx");
        expect(next.type).toBe("docx");
        expect(next.version_id).toBe("ver-1");
    });

    it("never changes the document it was given", () => {
        panelDocumentAtVersion(document, version({ filename: "Other.pdf" }));
        expect(document.title).toBe("Lease.docx");
        expect(document.version_id).toBe("ver-2");
    });
});
