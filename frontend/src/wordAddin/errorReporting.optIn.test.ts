/**
 * Word add-in telemetry is opt-in (ADR-18): the static bundle initialises
 * Sentry only when REACT_APP_SENTRY_DSN is baked in at build time. Edge
 * values of the build-time variables, and the webpack wiring that bakes them.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentryMock = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock("@sentry/react", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@sentry/react")>()),
    init: sentryMock.init,
}));

import { SHARED_SENTRY_DSNS, eventBudgetLimits } from "@pandian/client";
import {
    addinSentryOptions,
    initAddinErrorReporting,
} from "../../../word-addin/src/taskpane/lib/errorReporting";

const OWN = "https://own@own.sentry.invalid/7";
const KEYS = ["REACT_APP_SENTRY_DSN", "REACT_APP_SENTRY_DISABLED", "REACT_APP_SENTRY_MAX_REPEAT_EVENTS_PER_DAY"];

describe("addinSentryOptions edge values", () => {
    it.each([
        ["absent", undefined],
        ["empty", ""],
        ["whitespace", " \t\n"],
    ])("is disabled with no DSN (%s) in a production build", (_label, dsn) => {
        const options = addinSentryOptions("taskpane", { dsn, nodeEnv: "production" });
        expect(options.enabled).toBe(false);
        expect(options.dsn).toBeUndefined();
    });

    it("is disabled with no DSN in a development build too", () => {
        expect(addinSentryOptions("commands", { nodeEnv: "development" }).enabled).toBe(false);
    });

    it("REACT_APP_SENTRY_DISABLED=false does not turn reporting on without a DSN", () => {
        expect(addinSentryOptions("taskpane", { disabled: "false", nodeEnv: "production" }).enabled).toBe(false);
    });

    it("uses exactly the baked DSN (trimmed) and keeps privacy settings", () => {
        const options = addinSentryOptions("taskpane", { dsn: `  ${OWN} `, nodeEnv: "production" });
        expect(options).toMatchObject({ dsn: OWN, enabled: true });
        expect(options.dataCollection).toMatchObject({ userInfo: false, cookies: false, httpBodies: [] });
        expect(typeof options.beforeSend).toBe("function");
    });

    it("REACT_APP_SENTRY_DISABLED=true wins over a baked DSN", () => {
        expect(addinSentryOptions("taskpane", { dsn: OWN, disabled: "TRUE", nodeEnv: "production" }).enabled).toBe(false);
    });

    // A value that is not a DSN keeps telemetry off, with one warning and no echo.
    it.each(["undefined", "null", "not-a-dsn"])("treats %j as an invalid DSN: off", (dsn) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        expect(addinSentryOptions("taskpane", { dsn, nodeEnv: "production" })).toMatchObject({ enabled: false });
        expect(JSON.stringify(warn.mock.calls)).not.toContain(dsn.length > 4 ? dsn : "\u0000");
        warn.mockRestore();
    });

    it("applies no daily ceiling to an operator DSN (no shared project ships)", () => {
        expect(SHARED_SENTRY_DSNS).toEqual([]);
        expect(eventBudgetLimits(undefined, OWN, SHARED_SENTRY_DSNS).eventsPerDay).toBe(Infinity);
    });
});

describe("initAddinErrorReporting", () => {
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
        sentryMock.init.mockReset();
        for (const key of KEYS) {
            saved[key] = process.env[key];
            delete process.env[key];
        }
    });

    afterEach(() => {
        for (const key of KEYS) {
            if (saved[key] === undefined) delete process.env[key];
            else process.env[key] = saved[key];
        }
    });

    it.each(["taskpane", "commands"] as const)("does not initialise Sentry when no DSN was baked (%s)", (surface) => {
        expect(initAddinErrorReporting(surface)).toBe(false);
        expect(sentryMock.init).not.toHaveBeenCalled();
    });

    it("does not initialise for the empty string webpack bakes when the variable is unset", () => {
        process.env.REACT_APP_SENTRY_DSN = "";
        expect(initAddinErrorReporting("taskpane")).toBe(false);
        expect(sentryMock.init).not.toHaveBeenCalled();
    });

    it("initialises once against the baked DSN", () => {
        process.env.REACT_APP_SENTRY_DSN = OWN;
        expect(initAddinErrorReporting("taskpane")).toBe(true);
        expect(sentryMock.init).toHaveBeenCalledTimes(1);
        expect(sentryMock.init.mock.calls[0][0]).toMatchObject({ dsn: OWN, enabled: true });
    });
});

describe("word-addin/webpack.config.js", () => {
    const config = readFileSync(join(__dirname, "../../../word-addin/webpack.config.js"), "utf8");

    it("bakes the DSN only from the build environment, defaulting to empty", () => {
        expect(config).toMatch(/REACT_APP_SENTRY_DSN:\s*process\.env\.REACT_APP_SENTRY_DSN\s*\|\|\s*""/);
    });

    it("contains no DSN literal", () => {
        expect(config).not.toMatch(/https?:\/\/[\w-]+@/);
    });
});
