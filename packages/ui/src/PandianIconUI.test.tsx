import { render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PandianIcon } from "./PandianIconUI";

const part = (container: HTMLElement, name: string) =>
    container.querySelector(`[data-part="${name}"]`) as SVGElement;

const primary = (container: HTMLElement) => part(container, "arc").getAttribute("stroke");
const accent = (container: HTMLElement) => part(container, "ends").getAttribute("stroke");

afterEach(() => {
    document.documentElement.classList.remove("dark");
});

describe("PandianIcon structure", () => {
    it("draws the logo: an arc, its saffron ends, a ring, 24 spokes and a hub", () => {
        const { container } = render(<PandianIcon />);
        expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 512 512");
        expect(container.querySelectorAll('[data-part="spoke"]')).toHaveLength(24);
        for (const name of ["arc", "ends", "ring", "hub", "hub-dot"]) {
            expect(part(container, name), name).toBeTruthy();
        }
        expect(primary(container)).toBe("#1F2A5A");
        expect(accent(container)).toBe("#F28C28");
        expect(part(container, "hub").getAttribute("fill")).toBe("#F28C28");
    });

    it("has the geometry of icon.svg", () => {
        const source = readFileSync(
            resolve(__dirname, "../../../frontend/src/app/icon.svg"),
            "utf8",
        );
        const { container } = render(<PandianIcon />);
        expect(source).toContain(part(container, "arc").getAttribute("d"));
        expect(source).toContain(part(container, "ends").getAttribute("d"));
        expect(part(container, "ring").getAttribute("r")).toBe("146");
        // Each spoke runs from the hub's edge to the ring, as in icon.svg.
        const spokes = container.querySelectorAll('[data-part="spoke"]');
        const ends = (spoke: Element) =>
            ["x1", "y1", "x2", "y2"].map((name) => spoke.getAttribute(name));
        expect(source).toContain("M290.0 256.0L402.0 256.0");
        expect(ends(spokes[0])).toEqual(["290", "256", "402", "256"]);
        expect(source).toContain("M288.8 264.8L397.0 293.8");
        expect(ends(spokes[1])).toEqual(["288.8", "264.8", "397", "293.8"]);
    });

    it("keeps the size it is given", () => {
        const { container } = render(<PandianIcon size={30} />);
        const svg = container.querySelector("svg")!;
        expect(svg.getAttribute("width")).toBe("30");
        expect(svg.getAttribute("height")).toBe("30");
    });

    it("turns only while spinning", () => {
        const { container, rerender } = render(<PandianIcon />);
        const wrapper = container.firstElementChild as HTMLElement;
        expect(wrapper.style.animationPlayState).toBe("paused");
        rerender(<PandianIcon spin />);
        expect(wrapper.style.animationPlayState).toBe("running");
    });
});

describe("PandianIcon accessible name", () => {
    it("is decorative by default, for use beside the wordmark", () => {
        const { container } = render(<PandianIcon />);
        const svg = container.querySelector("svg")!;
        expect(svg.getAttribute("aria-hidden")).toBe("true");
        expect(svg.getAttribute("role")).toBeNull();
        expect(svg.getAttribute("aria-label")).toBeNull();
        expect(screen.queryByRole("img")).toBeNull();
    });

    it("is named Pandian when it stands alone", () => {
        render(<PandianIcon label="Pandian" />);
        expect(screen.getByRole("img", { name: "Pandian" })).toBeInTheDocument();
    });
});

describe("PandianIcon colours", () => {
    it("lightens the navy parts in dark mode and keeps the saffron", () => {
        document.documentElement.classList.add("dark");
        const { container } = render(<PandianIcon />);
        expect(primary(container)).toBe("#E2E8F0");
        expect(accent(container)).toBe("#F28C28");
        expect(part(container, "hub-dot").getAttribute("fill")).toBe("#0F172A");
    });

    it("swaps when the theme class changes while mounted", async () => {
        const { container } = render(<PandianIcon />);
        expect(primary(container)).toBe("#1F2A5A");
        document.documentElement.classList.add("dark");
        await waitFor(() => expect(primary(container)).toBe("#E2E8F0"));
        document.documentElement.classList.remove("dark");
        await waitFor(() => expect(primary(container)).toBe("#1F2A5A"));
    });

    it("colours a tinted mark in both themes, under the status palettes", () => {
        const { container, rerender } = render(<PandianIcon tint="violet" />);
        expect(primary(container)).toBe("#7c3aed");
        expect(accent(container)).toBe("#c4b5fd");

        document.documentElement.classList.add("dark");
        rerender(<PandianIcon tint="violet" />);
        expect(primary(container)).toBe("#7c3aed");

        rerender(<PandianIcon tint="violet" error />);
        expect(primary(container)).toBe("#DC2626");
    });

    it("keeps the status palettes in dark mode", () => {
        document.documentElement.classList.add("dark");
        const { container, rerender } = render(<PandianIcon done />);
        expect(primary(container)).toBe("#16A34A");
        rerender(<PandianIcon error />);
        expect(primary(container)).toBe("#DC2626");
    });
});
