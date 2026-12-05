import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The logo is drawn by one component, PandianIcon in packages/ui. The old
// product's twelve-blade glass mark must not come back anywhere, and every
// place that shows the Pandian logo must draw it through that component.
const repo = resolve(__dirname, "../../..");
const read = (file: string) => readFileSync(resolve(repo, file), "utf8");

function sources(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
        if (entry === "node_modules" || entry === ".next") continue;
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) out.push(...sources(full));
        else if (/\.(tsx?|css|svg)$/.test(entry) && !/\.test\./.test(entry)) out.push(full);
    }
    return out;
}

describe("the Pandian logo", () => {
    it("draws no old blade mark in any application or shared package", () => {
        const offenders = [
            "frontend/src",
            "word-addin/src",
            "packages/ui/src",
            "packages/client/src",
        ]
            .flatMap((dir) => sources(resolve(repo, dir)))
            .filter((file) => /glassFill|innerLight|M 40,0 A 4,4|-m-blade/.test(readFileSync(file, "utf8")));
        expect(offenders).toEqual([]);
    });

    it.each([
        "frontend/src/app/components/site-logo.tsx",
        "frontend/src/app/components/shared/SidebarLogo.tsx",
        "word-addin/src/taskpane/components/shell/WordAddinLogo.tsx",
        "word-addin/src/shared/chat/pandian-icon.tsx",
    ])("%s draws the logo through PandianIcon", (file) => {
        const src = read(file);
        expect(src).toMatch(/PandianIcon/);
        expect(src).not.toMatch(/<svg/);
    });

    it("keeps the onboarding header on the site logo", () => {
        expect(read("frontend/src/app/components/auth/OnboardingShell.tsx")).toMatch(
            /SiteLogo/,
        );
    });

    it("shares icon.svg's colours", () => {
        const icon = read("frontend/src/app/icon.svg");
        const component = read("packages/ui/src/PandianIconUI.tsx");
        for (const colour of ["#1F2A5A", "#F28C28"]) {
            expect(icon).toContain(colour);
            expect(component).toContain(colour);
        }
    });
});
