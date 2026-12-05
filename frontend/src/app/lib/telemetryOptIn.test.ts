// Telemetry is opt-in (ADR-18). The browser bundle carries only a placeholder
// DSN on a reserved .invalid host and sends to the same-origin tunnel; the
// Next server reports only with a DSN the operator set, used exactly and not
// ceilinged. Edge values for SENTRY_DSN and NEXT_PUBLIC_SENTRY_DSN.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { SHARED_SENTRY_DSNS, eventBudgetLimits } from "@pandian/client";
import {
    SENTRY_TUNNEL_PATH,
    TUNNEL_PLACEHOLDER_DSN,
    browserSentryOptions,
    describeReportingDestination,
    reportingDestination,
    serverSentryOptions,
} from "./errorReporting";
import { rewriteEnvelope, tunnelDecision } from "./sentryTunnel";

const env = (values: Record<string, string> = {}) =>
    ({ NODE_ENV: "production", ...values }) as NodeJS.ProcessEnv;
const OWN = "https://own@own.sentry.invalid/42";

describe("browser placeholder DSN", () => {
    it("is on a reserved .invalid host (RFC 2606) that can never resolve", () => {
        const url = new URL(TUNNEL_PLACEHOLDER_DSN);
        expect(url.hostname.endsWith(".invalid") || url.hostname === "invalid").toBe(true);
        expect(url.hostname).not.toMatch(/sentry\.io$/);
        // Still a syntactically valid DSN, so the SDK enables itself.
        expect(url.protocol).toBe("https:");
        expect(url.username).not.toBe("");
        expect(url.pathname).toMatch(/^\/\d+$/);
    });

    it("is what the browser options use, with the same-origin tunnel as the transport", () => {
        const options = browserSentryOptions({ nodeEnv: "production" });
        expect(options.dsn).toBe(TUNNEL_PLACEHOLDER_DSN);
        expect(options.tunnel).toBe(SENTRY_TUNNEL_PATH);
        expect(SENTRY_TUNNEL_PATH.startsWith("/")).toBe(true);
        expect(SENTRY_TUNNEL_PATH.startsWith("//")).toBe(false);
    });

    it("is never a destination the tunnel would forward to", () => {
        // Even if an operator pasted it as their DSN, it still only reaches
        // a host that cannot resolve.
        const decision = tunnelDecision(env({ SENTRY_DSN: TUNNEL_PLACEHOLDER_DSN }));
        if (decision.kind === "forward") expect(new URL(decision.url).hostname).toMatch(/\.invalid$/);
    });
});

describe("the browser SDK never contacts Sentry directly", () => {
    afterEach(async () => {
        await Sentry.close(0).catch(() => {});
        vi.unstubAllGlobals();
    });

    it("sends only to the same-origin tunnel, never to the placeholder host", async () => {
        const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
        vi.stubGlobal("fetch", fetchMock);
        const options = browserSentryOptions({ nodeEnv: "production" });
        // Keep this test to the transport: no console bridge or default
        // integrations that patch globals.
        Sentry.init({ ...options, integrations: [], defaultIntegrations: false, transport: undefined });
        Sentry.captureException(new Error("probe"));
        await Sentry.flush(2000);
        const urls = fetchMock.mock.calls.map((call) => String((call as unknown[])[0]));
        expect(urls.length).toBeGreaterThan(0);
        for (const url of urls) {
            expect(url).not.toMatch(/sentry\.invalid|sentry\.io/);
            expect(new URL(url, "http://localhost").pathname).toBe(SENTRY_TUNNEL_PATH);
        }
    });
});

describe("server-side destination edge values", () => {
    it.each([
        ["absent", {}],
        ["empty", { SENTRY_DSN: "", NEXT_PUBLIC_SENTRY_DSN: "" }],
        ["whitespace", { SENTRY_DSN: " \t", NEXT_PUBLIC_SENTRY_DSN: "\n" }],
        ["disabled=false only", { SENTRY_DISABLED: "false", NEXT_PUBLIC_SENTRY_DISABLED: "false" }],
    ])("is off with no DSN (%s)", (_label, values) => {
        const destination = reportingDestination(env(values));
        expect(destination).toMatchObject({ dsn: "", source: "unset" });
        expect(serverSentryOptions("server", env(values))).toMatchObject({ dsn: undefined, enabled: false });
        expect(serverSentryOptions("edge", env(values))).toMatchObject({ dsn: undefined, enabled: false });
        expect(tunnelDecision(env(values))).toEqual({ kind: "drop" });
        expect(describeReportingDestination(destination)).toMatch(/off/);
    });

    it("initialises the server against exactly the operator's DSN (trimmed)", () => {
        expect(serverSentryOptions("server", env({ SENTRY_DSN: `  ${OWN}\n` }))).toMatchObject({ dsn: OWN, enabled: true });
    });

    it("never prints the DSN key in the boot line", () => {
        const line = describeReportingDestination(reportingDestination(env({ SENTRY_DSN: OWN })));
        expect(line).not.toContain("own@");
    });

    // A value that is not a DSN keeps telemetry off, and the source says why.
    it.each(["undefined", "null", "not-a-dsn"])("treats %j as an invalid DSN: off, forwards nothing", (dsn) => {
        expect(reportingDestination(env({ SENTRY_DSN: dsn }))).toMatchObject({ dsn: "", source: "invalid" });
        expect(serverSentryOptions("server", env({ SENTRY_DSN: dsn }))).toMatchObject({ enabled: false });
        expect(tunnelDecision(env({ SENTRY_DSN: dsn }))).toEqual({ kind: "drop" });
    });

    it("treats a DSN on Sentry's SaaS ingest host as configured and uncapped", () => {
        const saas = ["https://k@o1", "ingest", "us", "sentry", "io/9"].join(".");
        expect(reportingDestination(env({ SENTRY_DSN: saas })).source).toBe("runtime");
        expect(eventBudgetLimits(undefined, saas, SHARED_SENTRY_DSNS)).toEqual({
            repeatEventsPerDay: Infinity,
            eventsPerDay: Infinity,
        });
    });

    it("ships no shared project for the 50/day ceiling", () => {
        expect(SHARED_SENTRY_DSNS).toEqual([]);
    });
});

describe("rewriteEnvelope header", () => {
    const decoder = new TextDecoder();
    const encode = (s: string) => new TextEncoder().encode(s);

    it("replaces any client-supplied DSN, including one with a different host", () => {
        const raw = encode(`${JSON.stringify({ dsn: "https://a@evil.invalid/1", sdk: { name: "x" } })}\n`);
        const out = rewriteEnvelope(raw, { dsn: OWN });
        expect(JSON.parse(decoder.decode(out!).split("\n")[0])).toEqual({ dsn: OWN, sdk: { name: "x" } });
    });

    it("adds the DSN when the client sent none", () => {
        const out = rewriteEnvelope(encode("{}\n"), { dsn: OWN });
        expect(JSON.parse(decoder.decode(out!).split("\n")[0])).toEqual({ dsn: OWN });
    });

    it.each(["", "[]", "null", "not json", '"string"'])("rejects a header of %j", (header) => {
        expect(rewriteEnvelope(encode(`${header}\n`), { dsn: OWN })).toBeNull();
    });
});
