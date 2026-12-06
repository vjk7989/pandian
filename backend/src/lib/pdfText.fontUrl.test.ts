import fs from "fs";
import { describe, expect, it } from "vitest";
import { STANDARD_FONT_DATA_URL } from "./pdfText";

describe("STANDARD_FONT_DATA_URL", () => {
  it("is a forward-slash directory pdf.js accepts and fs can read from", () => {
    expect(STANDARD_FONT_DATA_URL).toBeDefined();
    expect(STANDARD_FONT_DATA_URL!.endsWith("/")).toBe(true);
    expect(STANDARD_FONT_DATA_URL).not.toContain("\\");
    expect(fs.existsSync(`${STANDARD_FONT_DATA_URL}FoxitFixed.pfb`)).toBe(true);
  });
});
