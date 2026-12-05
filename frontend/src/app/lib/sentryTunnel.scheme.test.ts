/**
 * The tunnel parses the DSN itself before it builds an upstream URL, so it
 * must not depend on the resolver having screened the scheme. The real
 * resolver (`resolveDsn` in @pandian/client) only lets http(s) DSNs through
 * today; these tests pin the tunnel's own guard in case that rule loosens.
 */
import { describe, expect, it, vi } from "vitest";

const destination = vi.hoisted(() => ({ dsn: "", source: "runtime" as const }));
vi.mock("./errorReporting", () => ({ reportingDestination: () => destination }));

import { tunnelDecision } from "./sentryTunnel";

describe("tunnelDecision scheme guard", () => {
    it.each(["ftp://k@host.example/1", "javascript://k@host.example/1", "file://k@host.example/1"])(
        "drops a destination DSN with a non-http scheme: %s",
        (dsn) => {
            destination.dsn = dsn;
            expect(tunnelDecision({} as NodeJS.ProcessEnv)).toEqual({ kind: "drop" });
        },
    );

    it("forwards plain http as well as https", () => {
        destination.dsn = "http://k@sentry.local:9000/7";
        expect(tunnelDecision({} as NodeJS.ProcessEnv)).toEqual({
            kind: "forward",
            url: "http://sentry.local:9000/api/7/envelope/",
            dsn: "http://k@sentry.local:9000/7",
        });
    });
});
