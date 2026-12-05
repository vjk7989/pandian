export type { SourceDocumentType } from "@pandian/contracts";
import type { SourceDocumentType } from "@pandian/contracts";

export type { SourceDocumentMetadata } from "@pandian/contracts";
import type { SourceDocumentMetadata } from "@pandian/contracts";

export type { SourceDocumentAction } from "@pandian/contracts";
import type { SourceDocumentAction } from "@pandian/contracts";

export type { SourceDocumentQuote } from "@pandian/contracts";
import type { SourceDocumentQuote } from "@pandian/contracts";

export type { SourceSubdocument } from "@pandian/contracts";
import type { SourceSubdocument } from "@pandian/contracts";

export type { SourceDocument } from "@pandian/contracts";
import type { SourceDocument } from "@pandian/contracts";

/**
 * A provider-backed source read during one request, for example a document a
 * connector tool returned. `document` is the panel document without its body;
 * `text` is the complete canonical text, which cited quotes are verified
 * against (verbatim for a provider that verifies exactly) and which the panel
 * reads again from the provider when the source is opened later, so no copy
 * is stored with the chat.
 */
export type ExternalSource = { text: string; document: SourceDocument };

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.floor(value)
    : null;
}

export function caseDocumentId(clusterId: number): string {
  return `case:${Math.floor(clusterId)}`;
}

export function caseClusterId(documentId: string): number | null {
  const match = /^case:(\d+)$/.exec(documentId);
  if (!match) return null;
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function caseSubdocumentId(
  clusterId: number,
  opinionId: number | null,
  index = 0,
): string {
  return `${caseDocumentId(clusterId)}:opinion:${opinionId ?? index}`;
}

/** An Indian Kanoon document is one judgment; more than one is numbered. */
function judgmentTitle(index: number): string {
  return index === 0 ? "Judgment" : `Judgment ${index + 1}`;
}

export function normalizeCaseDocument(args: {
  clusterId: number;
  caseName?: string | null;
  citation?: string | null;
  citations?: string[];
  dateFiled?: string | null;
  /** The court, as Indian Kanoon names it (docsource). */
  court?: string | null;
  url?: string | null;
  pdfUrl?: string | null;
  /** The cited passage, and the opinion it is from when known. */
  quote?: string;
  opinionId?: number | null;
  opinions?: unknown[];
}): SourceDocument {
  const citation =
    stringValue(args.citation) ??
    args.citations
      ?.map(stringValue)
      .find((value): value is string => !!value) ??
    null;
  const caseName = stringValue(args.caseName);
  const title = [caseName, citation].filter(Boolean).join(", ") || "Case";
  const documentId = caseDocumentId(args.clusterId);
  const metadata: SourceDocumentMetadata[] = [];
  const court = stringValue(args.court);
  if (court) metadata.push({ label: "Court", value: court });
  const dateFiled = stringValue(args.dateFiled);
  if (dateFiled)
    metadata.push({ label: "Date", value: dateFiled, format: "date" });

  const actions: SourceDocumentAction[] = [];
  const pdfUrl = stringValue(args.pdfUrl);
  if (pdfUrl) {
    actions.push({ type: "download", url: pdfUrl });
  }
  const sourceUrl = stringValue(args.url);
  if (sourceUrl) {
    actions.push({ type: "link", url: sourceUrl });
  }

  const orderedOpinions = (args.opinions ?? [])
    .map((value, index) => ({ value: record(value), index }))
    .filter(
      (entry): entry is { value: UnknownRecord; index: number } =>
        !!entry.value,
    );
  const subdocuments: SourceSubdocument[] = orderedOpinions.map(
    ({ value, index }) => {
      const opinionId =
        numberValue(value.opinionId) ??
        numberValue(value.opinion_id) ??
        numberValue(value.id);
      return {
        document_id: caseSubdocumentId(args.clusterId, opinionId, index),
        title: judgmentTitle(index),
        type: "html",
        html: stringValue(value.html),
        text: stringValue(value.text),
      };
    },
  );

  const quote: SourceDocumentQuote | undefined = args.quote
    ? {
        quote: args.quote,
        target:
          typeof args.opinionId === "number"
            ? { subdocument_id: caseSubdocumentId(args.clusterId, args.opinionId) }
            : {},
      }
    : undefined;

  return {
    document_id: documentId,
    title,
    type: "case",
    metadata,
    ...(actions.length ? { actions } : {}),
    ...(quote ? { quote } : {}),
    ...(subdocuments.length ? { subdocuments } : {}),
  };
}

export function sourceDocumentType(filename: string): SourceDocumentType {
  const extension = filename.split(".").pop()?.toLowerCase();
  if (extension === "docx" || extension === "doc") return "docx";
  if (extension === "xlsx" || extension === "xlsm" || extension === "xls") {
    return "spreadsheet";
  }
  return "pdf";
}
