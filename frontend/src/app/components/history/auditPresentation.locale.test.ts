import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditTimestamp } from "./auditPresentation";

// A developer machine set to en-IN would hide a locale-less call, so the
// "browser" here is en-US: any call that omits the locale turns month-first.
const realToLocaleString = Date.prototype.toLocaleString;
const originalTz = process.env.TZ;

beforeEach(() => {
  vi.spyOn(Date.prototype, "toLocaleString").mockImplementation(function (
    this: Date,
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
  ) {
    return realToLocaleString.call(this, locales ?? "en-US", options);
  });
  process.env.TZ = "Asia/Kolkata";
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

// ICU separates "7:30" and "am" with a narrow no-break space; compare words.
const normal = (s: string) => s.replace(/\s+/g, " ");

describe("auditTimestamp renders day-first", () => {
  it("formats an unambiguous date with the month name after the day", () => {
    expect(normal(auditTimestamp("2026-12-05T06:30:00Z"))).toBe(
      "5 Dec 2026, 12:00 pm",
    );
  });

  it("reads 2026-03-04 as 4 March, not 3 April", () => {
    const text = normal(auditTimestamp("2026-03-04T06:30:00Z"));
    expect(text).toBe("4 Mar 2026, 12:00 pm");
    expect(text).not.toMatch(/Apr/);
  });

  it("keeps seconds and the zone name in exact mode", () => {
    expect(normal(auditTimestamp("2026-03-04T06:30:15Z", true))).toBe(
      "4 Mar 2026, 12:00:15 pm IST",
    );
  });

  it("keeps the minute granularity in the default mode", () => {
    expect(normal(auditTimestamp("2026-03-04T06:30:15Z"))).not.toContain(":15");
  });
});

describe("auditTimestamp near midnight follows the viewer's local zone", () => {
  // The helper formats in the browser's zone (no timeZone option). A UTC
  // timestamp late on 3 March is already 4 March in India.
  it("rolls a late-evening UTC time into the next Indian day", () => {
    expect(normal(auditTimestamp("2026-03-03T18:30:00Z"))).toBe(
      "4 Mar 2026, 12:00 am",
    );
  });

  it("keeps a just-before-midnight IST time on the same day", () => {
    expect(normal(auditTimestamp("2026-03-03T18:29:00Z"))).toBe(
      "3 Mar 2026, 11:59 pm",
    );
  });

  it("shows the earlier day to a viewer west of UTC", () => {
    process.env.TZ = "America/New_York";
    expect(normal(auditTimestamp("2026-03-04T02:00:00Z"))).toBe(
      "3 Mar 2026, 9:00 pm",
    );
  });
});

describe("auditTimestamp fallback", () => {
  it.each(["", "not a date", "2026-13-45T00:00:00Z"])(
    "returns 'Date unavailable' for %j",
    (value) => {
      expect(auditTimestamp(value)).toBe("Date unavailable");
      expect(auditTimestamp(value, true)).toBe("Date unavailable");
    },
  );
});
