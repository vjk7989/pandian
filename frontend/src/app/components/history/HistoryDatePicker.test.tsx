import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HistoryDatePicker } from "./HistoryDatePicker";

describe("HistoryDatePicker", () => {
  it("labels calendar days day-first", () => {
    render(
      <HistoryDatePicker
        id="from"
        label="From"
        value="2026-03-04"
        max="2026-12-31"
        disabled={false}
        onChange={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "From calendar" }));
    const day = screen.getAllByRole("button").find((b) =>
      /4 March/.test(b.getAttribute("aria-label") ?? ""),
    );
    expect(day).toBeDefined();
    expect(day?.getAttribute("aria-label")).not.toMatch(/March 4/);
  });
});
