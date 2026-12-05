import { describe, expect, it } from "vitest";
import { APP_LOCALE } from "./dateLocale";

describe("APP_LOCALE", () => {
  const date = new Date(Date.UTC(2026, 11, 5, 12));

  it("formats 2026-12-05 as 05/12/2026", () => {
    expect(
      date.toLocaleDateString(APP_LOCALE, {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        timeZone: "UTC",
      }),
    ).toBe("05/12/2026");
  });

  it("keeps month names day-first", () => {
    expect(
      date.toLocaleDateString(APP_LOCALE, {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }),
    ).toBe("5 Dec 2026");
  });
});
