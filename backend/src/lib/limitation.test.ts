import { describe, expect, it } from "vitest";
import { computeLimitation, LimitationError } from "./limitation";

describe("computeLimitation", () => {
  it("adds the period excluding the start day", () => {
    const r = computeLimitation({ article: "113", startDate: "15/03/2021" });
    expect(r.lastDate).toBe("15/03/2024");
    expect(r.rule).toMatch(/section 12\(1\)/);
    expect(computeLimitation({ article: "116(a)", startDate: "2024-01-10" }).lastDate).toBe("09/04/2024");
    expect(computeLimitation({ article: "Article 123", startDate: "01/01/2024" }).lastDate).toBe("31/01/2024");
  });

  it("clamps leap days and applies section 4", () => {
    expect(computeLimitation({ article: "54", startDate: "29/02/2020" }).lastDate).toBe("28/02/2023");
    const r = computeLimitation({ article: "117", startDate: "01/01/2024", closedDays: ["31/01/2024", "2024-02-01"] });
    expect(r.lastDate).toBe("02/02/2024");
    expect(r.rule).toMatch(/section 4/i);
  });

  it("throws typed errors", () => {
    expect(() => computeLimitation({ article: "1", startDate: "01/01/2024" })).toThrow(LimitationError);
    try {
      computeLimitation({ article: "54", startDate: "31/02/2024" });
    } catch (e) {
      expect((e as LimitationError).code).toBe("invalid_date");
    }
  });
});
