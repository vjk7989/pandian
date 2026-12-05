// @vitest-environment node
// Telemetry is opt-in (ADR-18). With no DSN on the Next server the browser
// tunnel answers 204 without reading, forwarding, storing or logging the
// envelope; with a DSN it forwards only to that DSN's host, whatever the
// envelope claims. Edge values of every variable that can switch it on.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const decoder = new TextDecoder();
const SECRET = "privileged-document-text-5f2b";

function envelope(header: object, items: object[][] = [[{ type: "event" }, { event_id: "a".repeat(32), message: SECRET }]]): string {
    return [header, ...items.flat()].map((l) => JSON.stringify(l)).join("\n") + "\n";
}

function post(body: string | Uint8Array, headers: Record<string, string> = {}) {
    return POST(
        new NextRequest("http://localhost:3000/monitoring", {
            method: "POST",
            headers: { "content-type": "application/x-sentry-envelope", ...headers },
            body: typeof body === "string" ? body : decoder.decode(body),
        }),
    );
}

const SENTRY_KEYS = [
    "SENTRY_DISABLED", "SENTRY_DSN", "SENTRY_ENVIRONMENT", "SENTRY_INSTALL",
    "NEXT_PUBLIC_SENTRY_DISABLED", "NEXT_PUBLIC_SENTRY_DSN", "SENTRY_MAX_REPEAT_EVENTS_PER_DAY",
];

describe("/monitoring with telemetry opt-in", () => {
    const fetchMock = vi.fn();
    const originalEnv = { ...process.env };
    let consoleSpies: ReturnType<typeof vi.spyOn>[] = [];
    let project = 0;

    beforeEach(() => {
        fetchMock.mockReset();
        fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
        vi.stubGlobal("fetch", fetchMock);
        for (const key of SENTRY_KEYS) delete process.env[key];
        (process.env as Record<string, string>).NODE_ENV = "production";
        consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
            vi.spyOn(console, level).mockImplementation(() => {}),
        );
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        process.env = { ...originalEnv };
    });

    function expectNothingLogged() {
        for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    }

    describe("no DSN on the server", () => {
        it.each([
            ["absent", {}],
            ["empty", { SENTRY_DSN: "", NEXT_PUBLIC_SENTRY_DSN: "" }],
            ["whitespace", { SENTRY_DSN: "  \t", NEXT_PUBLIC_SENTRY_DSN: " " }],
            ["SENTRY_DISABLED=false only", { SENTRY_DISABLED: "false" }],
        ])("answers 204 to an envelope and never calls fetch (%s)", async (_label, env) => {
            Object.assign(process.env, env);
            const response = await post(envelope({ dsn: "https://attacker@evil.invalid/1" }));
            expect(response.status).toBe(204);
            expect(await response.text()).toBe("");
            expect(fetchMock).not.toHaveBeenCalled();
            expectNothingLogged();
        });

        it("drops without reading the body: an oversized or empty body is still 204", async () => {
            expect((await post("x".repeat(2 * 1024 * 1024))).status).toBe(204);
            expect((await post("")).status).toBe(204);
            expect((await post("not an envelope")).status).toBe(204);
            expect(fetchMock).not.toHaveBeenCalled();
            expectNothingLogged();
        });

        it("ignores a lying content-length", async () => {
            const response = await post(envelope({}), { "content-length": "999999999" });
            expect(response.status).toBe(204);
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it("reports 'unset' from GET and never echoes a DSN", async () => {
            const response = GET();
            expect(response.headers.get("cache-control")).toBe("no-store");
            const body = (await response.json()) as Record<string, unknown>;
            expect(body).toEqual({ reports: "unset", see: "docs/observability.md#configuration" });
        });
    });

    describe("a DSN the tunnel cannot use", () => {
        // A value that is not a DSN is treated as unset (GET says "invalid"):
        // dropped, never forwarded anywhere else.
        it.each(["undefined", "null", "not-a-dsn", "ftp://k@sentry.invalid/1", "https://sentry.invalid/1", "https://k@sentry.invalid/abc"])(
            "drops envelopes for SENTRY_DSN=%j without calling fetch",
            async (dsn) => {
                process.env.SENTRY_DSN = dsn;
                const response = await post(envelope({ dsn: "https://attacker@evil.invalid/1" }));
                expect(response.status).toBe(204);
                expect(fetchMock).not.toHaveBeenCalled();
                expectNothingLogged();
                expect(((await GET().json()) as { reports: string }).reports).toBe("invalid");
            },
        );

        it("drops for a malformed baked NEXT_PUBLIC_SENTRY_DSN as well", async () => {
            process.env.NEXT_PUBLIC_SENTRY_DSN = "null";
            expect((await post(envelope({}))).status).toBe(204);
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe("a DSN on the server: no open relay", () => {
        beforeEach(() => {
            process.env.SENTRY_DSN = `https://ownkey@own.sentry.invalid/${500 + ++project}`;
        });

        it.each([
            ["another DSN", { dsn: "https://attacker@evil.invalid/1" }],
            ["a DSN on the same host, other project", { dsn: "https://ownkey@own.sentry.invalid/999999" }],
            ["no dsn", {}],
            ["a non-string dsn", { dsn: { host: "evil.invalid" } }],
        ])("forwards to the configured DSN's host only, whatever the header names (%s)", async (_label, header) => {
            const configured = process.env.SENTRY_DSN!;
            const response = await post(envelope(header));
            expect(response.status).toBe(200);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
            const target = new URL(url);
            expect(target.host).toBe("own.sentry.invalid");
            expect(target.pathname).toBe(`/api/${configured.split("/").pop()}/envelope/`);
            expect(url).not.toMatch(/evil|attacker|999999/);
            const sent = decoder.decode(new Uint8Array(init.body as ArrayBuffer));
            expect(JSON.parse(sent.split("\n")[0])).toMatchObject({ dsn: configured });
            expect(sent.split("\n")[0]).not.toMatch(/evil|attacker/);
        });

        it("ignores query strings or a request path trying to steer the destination", async () => {
            const response = await POST(
                new NextRequest("http://localhost:3000/monitoring?dsn=https://a@evil.invalid/1&url=https://evil.invalid/", {
                    method: "POST",
                    headers: { "x-sentry-dsn": "https://a@evil.invalid/1", host: "evil.invalid" },
                    body: envelope({ dsn: "https://a@evil.invalid/1" }),
                }),
            );
            expect(response.status).toBe(200);
            expect(new URL(fetchMock.mock.calls[0][0] as string).host).toBe("own.sentry.invalid");
        });

        it("keeps a self-hosted Sentry's path prefix and port", async () => {
            process.env.SENTRY_DSN = "http://k@sentry.example.invalid:9000/prefix/sub/77";
            await post(envelope({}));
            expect(fetchMock.mock.calls[0][0]).toBe("http://sentry.example.invalid:9000/prefix/sub/api/77/envelope/");
        });

        it("uses the runtime DSN over the baked one", async () => {
            process.env.NEXT_PUBLIC_SENTRY_DSN = "https://baked@baked.invalid/1";
            await post(envelope({}));
            expect(new URL(fetchMock.mock.calls[0][0] as string).host).toBe("own.sentry.invalid");
        });

        it("falls back to the baked DSN when the runtime one is whitespace", async () => {
            process.env.SENTRY_DSN = "   ";
            process.env.NEXT_PUBLIC_SENTRY_DSN = "https://baked@baked.invalid/3";
            await post(envelope({}));
            expect(fetchMock.mock.calls[0][0]).toBe("https://baked.invalid/api/3/envelope/");
        });

        it("drops everything when SENTRY_DISABLED=true even with a DSN", async () => {
            process.env.SENTRY_DISABLED = "TRUE";
            expect((await post(envelope({}))).status).toBe(204);
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it("never logs the envelope body, even when forwarding fails", async () => {
            fetchMock.mockRejectedValue(new Error(`connect failed ${SECRET}`));
            const response = await post(envelope({}));
            expect(response.status).toBe(502);
            for (const spy of consoleSpies) {
                for (const call of spy.mock.calls) {
                    expect(call.map(String).join(" ")).not.toContain(SECRET);
                }
            }
        });

        it("does not apply the shared 50/day ceiling to an operator's own DSN", async () => {
            // 60 distinct new issues in one process: all forwarded.
            for (let i = 0; i < 60; i++) {
                await post(
                    envelope({}, [[{ type: "event" }, {
                        event_id: i.toString(16).padStart(32, "0"),
                        exception: { values: [{ type: `E${i}`, stacktrace: { frames: [{ function: `f${i}` }] } }] },
                    }]]),
                );
            }
            expect(fetchMock).toHaveBeenCalledTimes(60);
        });
    });
});
