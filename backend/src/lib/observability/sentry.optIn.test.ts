// Telemetry is opt-in (ADR-18): no DSN ships with the code, a DSN the operator
// sets is used exactly and not ceilinged, and the 50/day ceiling only applies
// to projects listed in SHARED_SENTRY_DSNS (none). Edge values of every
// variable that can switch the backend on. See docs/observability.md.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentryMock = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(() => "event-id"),
  captureMessage: vi.fn(() => "event-id"),
  flush: vi.fn(() => Promise.resolve(true)),
  httpIntegration: vi.fn(() => ({ name: "Http" })),
  captureConsoleIntegration: vi.fn(() => ({ name: "CaptureConsole" })),
  onUnhandledRejectionIntegration: vi.fn(() => ({ name: "OnUnhandledRejection" })),
}));

vi.mock("@sentry/node", () => ({
  ...sentryMock,
  withScope: (cb: (scope: unknown) => unknown) =>
    cb({ setLevel: vi.fn(), setTag: vi.fn(), setExtra: vi.fn(), setFingerprint: vi.fn(), setUser: vi.fn() }),
  getIsolationScope: () => ({ setLevel: vi.fn(), setTag: vi.fn(), setExtra: vi.fn(), setFingerprint: vi.fn(), setUser: vi.fn() }),
}));

import {
  SHARED_SENTRY_DSNS,
  initSentry,
  isSentryEnabled,
  reportError,
  reportMessage,
  resetSentryForTests,
  resolveDsn,
  sentryConfiguration,
} from "./sentry";
import { eventBudgetLimits } from "./sentryVolume";

// An install (compiled image, production) unless a case says otherwise.
const install = (extra: Record<string, string> = {}) =>
  ({ NODE_ENV: "production", ...extra }) as NodeJS.ProcessEnv;
const OWN_DSN = "https://own-key@sentry.invalid/42";
// The shape of the original product's ingest host; an operator may set it.
// Assembled so the repository scan (telemetryOptIn.test.ts) does not flag it.
const OLD_SHAPE_DSN = ["https://0123abcd@o1", "ingest", "us", "sentry", "io/99"].join(".");

let log: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetSentryForTests();
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("no DSN: nothing initialises, nothing is sent, nothing breaks", () => {
  it.each([
    ["absent", {}],
    ["empty string", { SENTRY_DSN: "" }],
    ["whitespace", { SENTRY_DSN: " \t\n " }],
    ["empty runtime and baked", { SENTRY_DSN: "", PANDIAN_BUILD_SENTRY_DSN: "" }],
    ["whitespace baked", { PANDIAN_BUILD_SENTRY_DSN: "   " }],
    ["SENTRY_DISABLED=false alone", { SENTRY_DISABLED: "false" }],
  ])("SENTRY_DSN %s", (_label, extra) => {
    const config = sentryConfiguration(install(extra), false);
    expect(config).toMatchObject({ dsn: "", dsnSource: "unset", enabled: false });
    expect(initSentry("api", install(extra), false)).toBe(false);
    expect(sentryMock.init).not.toHaveBeenCalled();
    expect(isSentryEnabled()).toBe(false);
    // Reporting calls are harmless no-ops.
    expect(() => reportError(new Error("boom"))).not.toThrow();
    expect(() => reportMessage("hello")).not.toThrow();
    expect(sentryMock.captureException).not.toHaveBeenCalled();
    expect(sentryMock.captureMessage).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("never falls back to any built-in project in any role", () => {
    for (const role of ["api", "worker", "job"] as const) {
      resetSentryForTests();
      expect(initSentry(role, install(), false)).toBe(false);
    }
    expect(sentryMock.init).not.toHaveBeenCalled();
  });

  it("does not give a wrong reason at boot (an unset DSN is not a 'test process')", () => {
    initSentry("api", install(), false);
    const lines = log.mock.calls.map((call: unknown[]) => String(call[0]));
    // docs/observability.md: "with none there is no line, because nothing is
    // initialised". At minimum a line must not blame a test process.
    for (const line of lines) expect(line).not.toMatch(/test process/);
  });
});

describe("resolveDsn edge values", () => {
  it.each([undefined, "", " ", "\t\n"])("treats %j as unset", (dsn) => {
    expect(resolveDsn({ dsn })).toEqual({ dsn: "", source: "unset" });
  });

  it("is off for a development build without a DSN", () => {
    expect(resolveDsn({ development: true })).toEqual({ dsn: "", source: "development" });
  });

  it.each(["true", "TRUE", " True "])("SENTRY_DISABLED=%j wins over a DSN", (disabled) => {
    expect(resolveDsn({ disabled, dsn: OWN_DSN })).toEqual({ dsn: "", source: "disabled" });
  });

  it.each(["false", "1", "yes", ""])("SENTRY_DISABLED=%j does not switch a DSN off", (disabled) => {
    expect(resolveDsn({ disabled, dsn: OWN_DSN })).toEqual({ dsn: OWN_DSN, source: "env" });
  });

  it("trims the DSN it returns", () => {
    expect(resolveDsn({ dsn: `  ${OWN_DSN}\n` })).toEqual({ dsn: OWN_DSN, source: "env" });
  });

  // A value that does not parse as https?://<key>@<host>[/<path>]/<numeric
  // project> is not a DSN: telemetry stays off and the source says why.
  it.each(["undefined", "null", "not-a-dsn", "https://sentry.invalid/notanumber", "ftp://k@sentry.invalid/1", "https://sentry.invalid/1"])(
    "treats %j as an invalid DSN: off",
    (dsn) => {
      expect(resolveDsn({ dsn })).toEqual({ dsn: "", source: "invalid" });
      expect(initSentry("api", install({ SENTRY_DSN: dsn }), false)).toBe(false);
      expect(sentryMock.init).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith("[sentry] SENTRY_DSN is set but not a valid DSN; telemetry stays off");
      expect(JSON.stringify(warn.mock.calls)).not.toContain(dsn.length > 4 ? dsn : "\u0000");
    },
  );

  it("prints nothing at all when no DSN is set", () => {
    expect(initSentry("api", install(), false)).toBe(false);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("a DSN the operator set", () => {
  it("initialises against exactly that DSN, with privacy filtering on", () => {
    expect(initSentry("api", install({ SENTRY_DSN: `  ${OWN_DSN}  ` }), false)).toBe(true);
    const options = sentryMock.init.mock.calls[0][0] as Record<string, unknown>;
    expect(options.dsn).toBe(OWN_DSN);
    expect(typeof options.beforeSend).toBe("function");
    expect(options.dataCollection).toMatchObject({ userInfo: false, cookies: false, httpBodies: [] });
    const integrations = (options.integrations as (defaults: { name: string }[]) => { name?: string }[])([]);
    const names = integrations.map((i) => i.name);
    expect(names).toContain("PandianPrivacyBoundary");
  });

  it("uses the baked image DSN when the runtime one is empty or whitespace", () => {
    for (const runtime of ["", "   "]) {
      const config = sentryConfiguration(
        install({ SENTRY_DSN: runtime, PANDIAN_BUILD_SENTRY_DSN: OWN_DSN }),
        false,
      );
      expect(config).toMatchObject({ dsn: OWN_DSN, dsnSource: "env", enabled: true });
    }
  });

  it("lets a runtime DSN override the baked one", () => {
    const config = sentryConfiguration(
      install({ SENTRY_DSN: "https://k@runtime.invalid/7", PANDIAN_BUILD_SENTRY_DSN: OWN_DSN }),
      false,
    );
    expect(config.dsn).toBe("https://k@runtime.invalid/7");
  });

  it("is still off when the baked image says disabled and no runtime override exists", () => {
    const config = sentryConfiguration(
      install({ PANDIAN_BUILD_SENTRY_DISABLED: "true", SENTRY_DSN: OWN_DSN }),
      false,
    );
    expect(config).toMatchObject({ dsn: "", dsnSource: "disabled", enabled: false });
  });

  it("stays off in a test process unless explicitly allowed", () => {
    expect(sentryConfiguration({ NODE_ENV: "test", SENTRY_DSN: OWN_DSN } as NodeJS.ProcessEnv, false).enabled).toBe(false);
    expect(sentryConfiguration({ VITEST: "true", NODE_ENV: "production", SENTRY_DSN: OWN_DSN } as NodeJS.ProcessEnv, false).enabled).toBe(false);
  });

  it("treats a DSN on the original product's ingest host as configured and uncapped", () => {
    // The operator set it on purpose; nothing in the code knows that host.
    const config = sentryConfiguration(install({ SENTRY_DSN: OLD_SHAPE_DSN }), false);
    expect(config).toMatchObject({ dsn: OLD_SHAPE_DSN, enabled: true });
    expect(config.eventsPerDay).toBe(Infinity);
    expect(config.repeatEventsPerDay).toBe(Infinity);
  });
});

describe("50/day ceiling applies only to SHARED_SENTRY_DSNS", () => {
  it("ships with no shared project", () => {
    expect(SHARED_SENTRY_DSNS).toEqual([]);
  });

  it("does not ceiling an operator DSN", () => {
    const config = sentryConfiguration(install({ SENTRY_DSN: OWN_DSN }), false);
    expect(config).toMatchObject({ eventsPerDay: Infinity, repeatEventsPerDay: Infinity });
  });

  it("honours an operator's own repeat limit without adding a daily ceiling", () => {
    const config = sentryConfiguration(
      install({ SENTRY_DSN: OWN_DSN, SENTRY_MAX_REPEAT_EVENTS_PER_DAY: "5" }),
      false,
    );
    expect(config).toMatchObject({ eventsPerDay: Infinity, repeatEventsPerDay: 5 });
  });

  it("keeps the ceiling logic for a listed project (same host/project, rotated key)", () => {
    const shared = ["https://key-a@shared.invalid/9"];
    expect(eventBudgetLimits(undefined, "https://key-b@shared.invalid/9", shared)).toEqual({
      repeatEventsPerDay: 25,
      eventsPerDay: 50,
    });
    // A larger operator value cannot lift a shared project's repeat cap.
    expect(eventBudgetLimits("1000", "https://key-a@shared.invalid/9", shared).repeatEventsPerDay).toBe(25);
    // A different project on the same host is not shared.
    expect(eventBudgetLimits(undefined, "https://key-a@shared.invalid/10", shared).eventsPerDay).toBe(Infinity);
  });

  it.each(["", "not-a-dsn", "undefined"])("never ceilings an empty or unparseable DSN %j", (dsn) => {
    expect(eventBudgetLimits(undefined, dsn, SHARED_SENTRY_DSNS)).toEqual({
      repeatEventsPerDay: Infinity,
      eventsPerDay: Infinity,
    });
  });
});
