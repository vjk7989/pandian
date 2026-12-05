import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// AC2: the mark stays legible in both themes. Its navy parts (light) and
// their dark-mode replacement must reach the WCAG 1.4.11 non-text contrast
// of 3:1 against the app's page background and surface, taken from the design
// tokens globals.css imports (not hard-coded here).
const repo = resolve(__dirname, "../../..");
const read = (file: string) => readFileSync(resolve(repo, file), "utf8");

function blockOf(css: string, selector: string): string {
    const start = css.search(new RegExp(`(^|\\n)${selector.replace(".", "\\.")}\\s*\\{`));
    expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
    const open = css.indexOf("{", start);
    return css.slice(open + 1, css.indexOf("}", open));
}

function token(block: string, name: string): string {
    const match = block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
    expect(match, name).not.toBeNull();
    return match![1];
}

function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

function paletteColour(component: string, palette: string, key: string): string {
    const block = component.slice(component.indexOf(`const ${palette}`));
    const match = block.match(new RegExp(`${key}:\\s*"(#[0-9a-fA-F]{6})"`));
    expect(match, `${palette}.${key}`).not.toBeNull();
    return match![1];
}

describe("Pandian mark contrast against the app's backgrounds", () => {
    const globals = read("frontend/src/app/globals.css");
    const tokensFile = "packages/ui/styles/DesignTokensUI.css";
    const tokens = read(tokensFile);
    const component = read("packages/ui/src/PandianIconUI.tsx");
    const light = blockOf(tokens, ":root");
    const dark = blockOf(tokens, ".dark");

    it("reads the tokens globals.css actually imports", () => {
        expect(globals).toContain("packages/ui/styles/DesignTokensUI.css");
    });

    it.each(["--app-background", "--app-surface", "--app-floating"])(
        "navy #1F2A5A on light %s is at least 3:1",
        (name) => {
            const navy = paletteColour(component, "BRAND_PALETTE", "primary");
            expect(navy.toUpperCase()).toBe("#1F2A5A");
            expect(contrast(navy, token(light, name))).toBeGreaterThanOrEqual(3);
        },
    );

    it.each(["--app-background", "--app-surface", "--app-floating"])(
        "the dark-mode replacement on dark %s is at least 3:1",
        (name) => {
            const replacement = paletteColour(component, "DARK_BRAND_PALETTE", "primary");
            expect(replacement.toUpperCase()).not.toBe("#1F2A5A");
            expect(contrast(replacement, token(dark, name))).toBeGreaterThanOrEqual(3);
        },
    );

    it("the navy would fail on the dark background, which is why it is replaced", () => {
        expect(contrast("#1F2A5A", token(dark, "--app-background"))).toBeLessThan(3);
    });

    it("the hub dot stays visible on the saffron hub in both themes", () => {
        const accent = paletteColour(component, "BRAND_PALETTE", "accent");
        for (const palette of ["BRAND_PALETTE", "DARK_BRAND_PALETTE"]) {
            const hub = paletteColour(component, palette, "hub");
            expect(contrast(hub, accent), palette).toBeGreaterThanOrEqual(3);
        }
    });

    it("the status palettes are legible on both page backgrounds", () => {
        for (const palette of ["DONE_PALETTE", "ERROR_PALETTE"]) {
            const primary = paletteColour(component, palette, "primary");
            for (const block of [light, dark]) {
                expect(
                    contrast(primary, token(block, "--app-background")),
                    palette,
                ).toBeGreaterThanOrEqual(3);
            }
        }
    });
});
