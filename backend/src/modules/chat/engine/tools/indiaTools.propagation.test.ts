import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../lib/limitation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/limitation")>();
  return {
    ...actual,
    computeLimitation: vi.fn(() => {
      throw new TypeError("boom from inside the library");
    }),
  };
});

import { runComputeLimitation } from "./indiaTools";

describe("compute_limitation: non-LimitationError failures", () => {
  it("propagates an unexpected exception instead of turning it into a tool result", () => {
    expect(() =>
      runComputeLimitation({ article: "113", start_date: "15/03/2022" }),
    ).toThrow(TypeError);
  });
});
