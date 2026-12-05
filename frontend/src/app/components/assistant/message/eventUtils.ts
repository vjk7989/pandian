import type { AssistantEvent } from "../../shared/types";

export function isRenderableEvent(event: AssistantEvent): boolean {
    return (
        event.type !== "error" &&
        event.type !== "ask_inputs_response" &&
        event.type !== "case_citation" &&
        event.type !== "case_opinions" &&
        event.type !== "web_sources" &&
        event.type !== "response_details"
    );
}

export function withDelegationEvents(events: AssistantEvent[]): AssistantEvent[] {
    return events.flatMap((event) =>
        event.type === "delegation" ? [event, ...event.events] : [event],
    );
}

export function eventErrorMessage(event: AssistantEvent): string | null {
    if (event.type === "error") {
        return event.safe_to_display
            ? event.message
            : "Sorry, something went wrong.";
    }
    if ("error" in event && typeof event.error === "string" && event.error) {
        // Web tool errors are written for the user by the server.
        return event.type === "web_search" || event.type === "web_read"
            ? event.error
            : "Sorry, something went wrong.";
    }
    return null;
}

/**
 * Label for a connector tool: the connector's own title when it sent one,
 * otherwise its identifier made readable ("get_workspace_teams" becomes
 * "Get workspace teams").
 */
export function connectorToolLabel(
    toolName: string,
    toolTitle?: string | null,
): string {
    const title = toolTitle?.trim();
    if (title) return title;
    const words = toolName.replace(/[_-]+/g, " ").trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : toolName;
}

export function toolCallLabel(name: string): string {
    if (name === "create_text_card") return "Preparing text...";
    if (name === "cite_sources") return "Recording citations...";
    if (name === "ask_inputs") return "Asking for input...";
    if (name === "generate_docx") return "Creating document...";
    if (name === "generate_excel") return "Creating spreadsheet...";
    if (name === "generate_ppt") return "Creating presentation...";
    if (name === "edit_document") return "Editing document...";
    if (name === "read_document") return "Reading document...";
    if (name === "fetch_documents") return "Reading documents...";
    if (name === "find_in_document") return "Searching document...";
    if (name === "find_documents") return "Searching documents...";
    if (name === "replicate_document") return "Copying document...";
    if (name === "read_workflow") return "Reading workflow...";
    if (name === "list_workflows") return "Loading workflows...";
    if (name === "list_documents") return "Loading documents...";
    if (name === "indiankanoon_search_case_law")
        return "Searching case law...";
    if (name === "indiankanoon_get_cases") return "Fetching cases...";
    if (name === "indiankanoon_find_in_case") return "Searching case...";
    if (name === "indiankanoon_read_case") return "Reading case...";
    if (name === "indiankanoon_verify_citations")
        return "Verifying citations...";
    if (name === "verify_document_citations") return "Checking citations...";
    if (name === "compare_passage" || name === "indiankanoon_compare_passage")
        return "Comparing passage...";
    if (name === "map_statute_section") return "Mapping statute section...";
    if (name === "compute_limitation") return "Computing limitation...";
    if (name === "web_search") return "Searching the web...";
    if (name === "read_webpage") return "Reading web page...";
    if (name === "delegate") return "Starting a subagent...";
    if (name.startsWith("mcp_")) return "Using connector...";
    return name ? `Running ${name}...` : "Working...";
}

/** How a citation check ended, as plain text. */
export function citationStatusLabel(
    status: "ok" | "ambiguous" | "not_found" | "invalid" | "web_match",
): string {
    switch (status) {
        case "ok":
            return "Verified";
        case "ambiguous":
            return "Ambiguous: several judgments may match";
        case "not_found":
            return "Not found";
        case "invalid":
            return "Not an Indian citation";
        case "web_match":
            return "Web match, less authoritative";
    }
}

/** How a passage compared with the judgment, as plain text. */
export function passageMatchLabel(found: "exact" | "close" | "not_found"): string {
    return found === "exact"
        ? "Exact match"
        : found === "close"
          ? "Close match"
          : "Not found in the judgment";
}

/** Court, date (DD/MM/YYYY) and, when known, how often a judgment is cited. */
export function caseDetailLine(parts: {
    court?: string | null;
    date?: string | null;
    citationCount?: number | null;
}): string | null {
    const line = [
        parts.court,
        parts.date,
        typeof parts.citationCount === "number"
            ? `Cited ${parts.citationCount} ${parts.citationCount === 1 ? "time" : "times"}`
            : null,
    ]
        .filter(Boolean)
        .join(" · ");
    return line || null;
}

/** An ISO date (2017-08-24) as DD/MM/YYYY; other text is returned as it is. */
export function formatCaseDate(value: string | null | undefined): string | null {
    if (!value) return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}
