import { expect, it, vi } from "vitest";
import { eventBudget, eventBudgetLimits, privacyBoundaryIntegration } from "@pandian/client";
import { serverSentryOptions } from "./errorReporting";
import { addinSentryOptions } from "../../../../word-addin/src/taskpane/lib/errorReporting";

// A shared project the ceiling protects: none ships with the code, so tests supply one.
const SHARED_DSN = "https://sharedkey@sentry.invalid/7";

it.each(["server", "edge", "addin"] as const)("%s leaves a configured DSN independent: no shared project ships with the code", async runtime => {
    for (const [dsn, count] of [["https://ownkey@sentry.invalid/41", 60], ["https://own@sentry.invalid/42", 60]] as const) {
        const options = runtime === "addin"
            ? addinSentryOptions("taskpane", { nodeEnv: "production", dsn })
            : serverSentryOptions(runtime, { NODE_ENV: "production", SENTRY_DSN: dsn });
        const integrations = options.integrations;
        if (!Array.isArray(integrations)) throw new Error("Expected explicit integrations");
        const integration = integrations.find(item => item.name === "PandianPrivacyBoundary");
        const send = vi.fn<(envelope: unknown) => Promise<{ statusCode: number }>>(async () => ({ statusCode: 200 }));
        const transport = { send };
        // Drive the configured final transport, not a separately constructed budget.
        (integration as unknown as { setup(client: unknown): void }).setup({ getTransport: () => transport });
        for (let n = 0; n < 60; n++) await transport.send([{}, [[{ type: "event" }, { message: "PRIVATE_QUOTA_CANARY", tags: { diagnostic_test: "true" } }]]]);
        expect(send).toHaveBeenCalledTimes(count);
        expect(JSON.stringify(send.mock.calls)).not.toContain("PRIVATE_QUOTA_CANARY");
    }
});

it("a shared project's ceiling is keyed to the resolved destination, even for an explicit DSN or a rotated key", async () => {
    for (const dsn of [SHARED_DSN, "https://rotatedkey@sentry.invalid/7"]) {
        const integration = privacyBoundaryIntegration({ acceptEvent: eventBudget(eventBudgetLimits(undefined, dsn, [SHARED_DSN])) });
        const send = vi.fn<(envelope: unknown) => Promise<{ statusCode: number }>>(async () => ({ statusCode: 200 }));
        const transport = { send };
        (integration as unknown as { setup(client: unknown): void }).setup({ getTransport: () => transport });
        for (let n = 0; n < 60; n++) await transport.send([{}, [[{ type: "event" }, { message: "PRIVATE_QUOTA_CANARY", tags: { diagnostic_test: "true" } }]]]);
        expect(send).toHaveBeenCalledTimes(50);
    }
});

it("bounds legacy-server 503 copies and reserves capacity for a new failure on a shared project", async () => {
    const runtime = "server";
    let at = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => at);
    try {
        void runtime;
        const integration = privacyBoundaryIntegration({ acceptEvent: eventBudget(eventBudgetLimits(undefined, SHARED_DSN, [SHARED_DSN])) });
        const send = vi.fn<(envelope: unknown) => Promise<{ statusCode: number }>>(async () => ({ statusCode: 200 }));
        const transport = { send };
        (integration as unknown as { setup(client: unknown): void }).setup({ getTransport: () => transport });
        for (let hour = 0; hour < 23; hour++) {
            at = hour * 61 * 60_000;
            for (const code of ["upstream_unavailable", "schema_out_of_date"]) {
                // Older servers provide the code without a reporting owner.
                await transport.send([{}, [[{ type: "event" }, { level: "error", tags: {
                    operation: "api.request", http_status: 503, error_code: code,
                    http_route: code === "upstream_unavailable" ? "/projects" : "/documents",
                } }]]]);
            }
        }
        expect(send).toHaveBeenCalledTimes(27); // Two first sightings and 25 repeats.
        await transport.send([{}, [[{ type: "event" }, { level: "error", tags: { operation: "documents.upload" } }]]]);
        expect(send).toHaveBeenCalledTimes(28);
    } finally { clock.mockRestore(); }
});
