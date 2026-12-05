import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { diagnosticRoute } from "./sentryPrivacy";

// B1: the MCP endpoint (/api/mcp, ADR-10) is fixed route vocabulary, so its
// route survives diagnostics instead of collapsing to ":id". The backend copy
// must agree (sentryEvent.sync.test.ts checks byte equality).

function routeParts(file: string): string[] {
    const match = readFileSync(file, "utf8").match(/const ROUTE_PARTS = new Set\(\('([^']*)'\)/);
    expect(match).not.toBeNull();
    return match![1].split(" ");
}

describe("diagnostic route vocabulary: mcp", () => {
    it("keeps /api/mcp as a route", () => {
        expect(diagnosticRoute("/api/mcp")).toBe("/api/mcp");
        expect(diagnosticRoute("https://host.test/api/mcp?session=secret#x")).toBe("/api/mcp");
    });

    it("still replaces anything after it that is not vocabulary", () => {
        expect(diagnosticRoute("/api/mcp/alice@firm.test")).toBe("/api/mcp/:id");
        expect(diagnosticRoute("/api/MCP")).toBe("/api/:id");
        expect(diagnosticRoute("/api/mcp-server")).toBe("/api/:id");
    });

    it("lists mcp exactly once, in both the shared and backend copies", () => {
        const shared = routeParts(path.resolve(__dirname, "sentryPrivacy.ts"));
        const backend = routeParts(
            path.resolve(__dirname, "../../../backend/src/lib/observability/sentryPrivacy.ts"),
        );
        expect(shared.filter((p) => p === "mcp")).toHaveLength(1);
        expect(backend).toEqual(shared);
        expect(new Set(shared).size).toBe(shared.length);
    });
});
