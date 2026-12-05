import { act, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PANDIAN_ICON_TINTS, PandianIcon } from "./PandianIconUI";

// Edge cases for the Pandian mark (L3): geometry parity with icon.svg parsed
// as SVG (not string-matched), size handling, the theme observer's lifecycle,
// status precedence in both themes, and the accessible-name rules.

const ICON_SVG = resolve(__dirname, "../../../frontend/src/app/icon.svg");

const part = (root: ParentNode, name: string) =>
    root.querySelector(`[data-part="${name}"]`) as SVGElement;

const numbers = (d: string | null) =>
    (d ?? "").match(/-?\d+(?:\.\d+)?/g)!.map(Number);

const commands = (d: string | null) => (d ?? "").replace(/[^A-Za-z]/g, "");

const near = (a: number, b: number, tolerance = 0.06) => Math.abs(a - b) <= tolerance;

function parseIconSvg() {
    const doc = new DOMParser().parseFromString(
        readFileSync(ICON_SVG, "utf8"),
        "image/svg+xml",
    );
    const svg = doc.documentElement;
    const groups = Array.from(svg.querySelectorAll(":scope > g"));
    const [navyGroup, saffronGroup] = groups;
    const navyPaths = Array.from(navyGroup.querySelectorAll("path"));
    const arc = navyPaths.find((p) => p.getAttribute("d")!.includes("A"))!;
    const spokes = navyPaths.find((p) => !p.getAttribute("d")!.includes("A"))!;
    const ring = navyGroup.querySelector("circle")!;
    const ends = saffronGroup.querySelector("path")!;
    const [hub, hubDot] = Array.from(svg.querySelectorAll(":scope > circle"));
    return { svg, navyGroup, saffronGroup, arc, spokes, ring, ends, hub, hubDot };
}

type Segment = { x1: number; y1: number; x2: number; y2: number };

function iconSpokes(d: string): Segment[] {
    const out: Segment[] = [];
    const re = /M\s*(-?[\d.]+)\s+(-?[\d.]+)\s*L\s*(-?[\d.]+)\s+(-?[\d.]+)/g;
    for (const m of d.matchAll(re)) {
        out.push({ x1: +m[1], y1: +m[2], x2: +m[3], y2: +m[4] });
    }
    return out;
}

const angleOf = ({ x1, y1, x2, y2 }: Segment) => {
    const deg = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
    return (deg + 360) % 360;
};

const sortByAngle = (segments: Segment[]) =>
    [...segments].sort((a, b) => angleOf(a) - angleOf(b));

const lower = (value: string | null | undefined) => (value ?? "").toLowerCase();

afterEach(() => {
    document.documentElement.classList.remove("dark");
    vi.unstubAllGlobals();
});

describe("PandianIcon geometry parity with icon.svg (AC1)", () => {
    it("has the same viewBox", () => {
        const icon = parseIconSvg();
        const { container } = render(<PandianIcon />);
        expect(container.querySelector("svg")!.getAttribute("viewBox")).toBe(
            icon.svg.getAttribute("viewBox"),
        );
    });

    it("draws the arc and its saffron ends with the same commands and coordinates", () => {
        const icon = parseIconSvg();
        const { container } = render(<PandianIcon />);
        for (const [mine, theirs] of [
            [part(container, "arc"), icon.arc],
            [part(container, "ends"), icon.ends],
        ] as const) {
            expect(commands(mine.getAttribute("d"))).toBe(commands(theirs.getAttribute("d")));
            const a = numbers(mine.getAttribute("d"));
            const b = numbers(theirs.getAttribute("d"));
            expect(a).toHaveLength(b.length);
            a.forEach((value, i) => expect(near(value, b[i]), `d[${i}] ${value} vs ${b[i]}`).toBe(true));
        }
    });

    it("keeps the arc and its ends on the 230 radius, the arc spanning 270 degrees with the ends", () => {
        const { container } = render(<PandianIcon />);
        const arc = numbers(part(container, "arc").getAttribute("d"));
        // M x y A rx ry rot large sweep x y
        const [sx, sy, rx, ry, , , , ex, ey] = arc;
        expect(rx).toBe(230);
        expect(ry).toBe(230);
        expect(Math.hypot(sx - 256, sy - 256)).toBeCloseTo(230, 0);
        expect(Math.hypot(ex - 256, ey - 256)).toBeCloseTo(230, 0);
        // The arc plus both saffron ends cover 0..270 degrees (clockwise in
        // SVG space, from 3 o'clock round to 12 o'clock): a 90-degree gap.
        const ends = numbers(part(container, "ends").getAttribute("d"));
        const startOfEnds = Math.atan2(ends[1] - 256, ends[0] - 256);
        const endOfEnds = Math.atan2(ends[ends.length - 1] - 256, ends[ends.length - 2] - 256);
        expect((startOfEnds * 180) / Math.PI).toBeCloseTo(0, 0);
        expect((endOfEnds * 180) / Math.PI).toBeCloseTo(-90, 0);
    });

    it("has the same ring, hub and hub-dot radii and centres", () => {
        const icon = parseIconSvg();
        const { container } = render(<PandianIcon />);
        for (const [mine, theirs] of [
            [part(container, "ring"), icon.ring],
            [part(container, "hub"), icon.hub],
            [part(container, "hub-dot"), icon.hubDot],
        ] as const) {
            for (const attr of ["cx", "cy", "r"]) {
                expect(Number(mine.getAttribute(attr)), attr).toBe(
                    Number(theirs.getAttribute(attr)),
                );
            }
        }
    });

    it("has 24 spokes 15 degrees apart that match icon.svg's within rounding", () => {
        const icon = parseIconSvg();
        const theirs = sortByAngle(iconSpokes(icon.spokes.getAttribute("d")!));
        expect(theirs).toHaveLength(24);

        const { container } = render(<PandianIcon />);
        const mine = sortByAngle(
            Array.from(container.querySelectorAll('[data-part="spoke"]')).map((line) => ({
                x1: Number(line.getAttribute("x1")),
                y1: Number(line.getAttribute("y1")),
                x2: Number(line.getAttribute("x2")),
                y2: Number(line.getAttribute("y2")),
            })),
        );
        expect(mine).toHaveLength(24);

        mine.forEach((spoke, i) => {
            for (const key of ["x1", "y1", "x2", "y2"] as const) {
                expect(Number.isFinite(spoke[key])).toBe(true);
                expect(near(spoke[key], theirs[i][key]), `spoke ${i} ${key}`).toBe(true);
            }
            // Every 15 degrees, within a rounding tolerance.
            expect(Math.abs(angleOf(spoke) - i * 15)).toBeLessThan(0.5);
            // From the hub's edge (34) to the ring (146).
            expect(Math.hypot(spoke.x1 - 256, spoke.y1 - 256)).toBeCloseTo(34, 0);
            expect(Math.hypot(spoke.x2 - 256, spoke.y2 - 256)).toBeCloseTo(146, 0);
        });
    });

    it("uses icon.svg's stroke widths", () => {
        const icon = parseIconSvg();
        const { container } = render(<PandianIcon />);
        expect(part(container, "arc").getAttribute("stroke-width")).toBe(
            icon.arc.getAttribute("stroke-width"),
        );
        expect(part(container, "ring").getAttribute("stroke-width")).toBe(
            icon.ring.getAttribute("stroke-width"),
        );
        expect(part(container, "spoke").getAttribute("stroke-width")).toBe(
            icon.spokes.getAttribute("stroke-width"),
        );
        expect(part(container, "ends").getAttribute("stroke-width")).toBe(
            icon.saffronGroup.getAttribute("stroke-width"),
        );
    });

    it("uses icon.svg's colours in the light brand palette", () => {
        const icon = parseIconSvg();
        const navy = lower(icon.navyGroup.getAttribute("stroke"));
        const saffron = lower(icon.saffronGroup.getAttribute("stroke"));
        expect(navy).toBe("#1f2a5a");
        expect(saffron).toBe("#f28c28");
        const { container } = render(<PandianIcon />);
        for (const name of ["arc", "ring"]) {
            expect(lower(part(container, name).getAttribute("stroke")), name).toBe(navy);
        }
        container.querySelectorAll('[data-part="spoke"]').forEach((spoke) =>
            expect(lower(spoke.getAttribute("stroke"))).toBe(navy),
        );
        expect(lower(part(container, "ends").getAttribute("stroke"))).toBe(saffron);
        expect(lower(part(container, "hub").getAttribute("fill"))).toBe(
            lower(icon.hub.getAttribute("fill")),
        );
        expect(lower(part(container, "hub-dot").getAttribute("fill"))).toBe(
            lower(icon.hubDot.getAttribute("fill")),
        );
    });

    it("draws exactly one mark per render and no gradients, clips or ids (old blade mark gone)", () => {
        const { container } = render(<PandianIcon />);
        expect(container.querySelectorAll("svg")).toHaveLength(1);
        expect(container.querySelector("defs, linearGradient, clipPath, use, [id]")).toBeNull();
    });
});

describe("PandianIcon size (AC2: no layout shift)", () => {
    it.each([0, 16, 24, 48, 16.5, 22.25])("size %s sets width and height and keeps the viewBox", (size) => {
        const { container } = render(<PandianIcon size={size} />);
        const svg = container.querySelector("svg")!;
        expect(svg.getAttribute("width")).toBe(String(size));
        expect(svg.getAttribute("height")).toBe(String(size));
        expect(svg.getAttribute("viewBox")).toBe("0 0 512 512");
        expect(svg.outerHTML).not.toMatch(/NaN|undefined|Infinity/);
    });

    it("defaults to 24 when no size is given", () => {
        const { container } = render(<PandianIcon />);
        const svg = container.querySelector("svg")!;
        expect(svg.getAttribute("width")).toBe("24");
        expect(svg.getAttribute("height")).toBe("24");
    });

    it("is a square block inside an inline-block, non-shrinking wrapper", () => {
        const { container } = render(<PandianIcon size={22} />);
        const wrapper = container.firstElementChild as HTMLElement;
        expect(wrapper.tagName).toBe("SPAN");
        expect(wrapper.className.split(/\s+/)).toEqual(
            expect.arrayContaining(["shrink-0", "inline-block"]),
        );
        expect((container.querySelector("svg") as SVGSVGElement).style.display).toBe("block");
    });

    it("lets a caller style override the wrapper without losing the paused state", () => {
        const { container } = render(<PandianIcon style={{ marginTop: 2 }} />);
        const wrapper = container.firstElementChild as HTMLElement;
        expect(wrapper.style.marginTop).toBe("2px");
        expect(wrapper.style.animationPlayState).toBe("paused");
    });
});

describe("PandianIcon spin wrapper and reduced motion", () => {
    // HEAD's (pre-L3) wrapper used exactly these classes and no
    // motion-reduce variant; L3 must not regress that. Note: neither the old
    // nor the new mark honours prefers-reduced-motion (reported separately).
    it("keeps the previous wrapper's animation classes", () => {
        const { container } = render(<PandianIcon spin />);
        const wrapper = container.firstElementChild as HTMLElement;
        expect(wrapper.className).toBe("shrink-0 inline-block animate-[spin_3s_linear_infinite] motion-reduce:animate-none");
        expect(wrapper.style.animationPlayState).toBe("running");
    });

    it("pauses again when spin turns off", () => {
        const { container, rerender } = render(<PandianIcon spin />);
        rerender(<PandianIcon />);
        expect((container.firstElementChild as HTMLElement).style.animationPlayState).toBe("paused");
    });
});

describe("PandianIcon theme observer lifecycle (AC2)", () => {
    function trackObservers() {
        const created: { observe: number; disconnect: number }[] = [];
        const Real = globalThis.MutationObserver;
        class Tracking extends Real {
            stats = { observe: 0, disconnect: 0 };
            constructor(cb: MutationCallback) {
                super(cb);
                created.push(this.stats);
            }
            observe(target: Node, options?: MutationObserverInit) {
                this.stats.observe += 1;
                super.observe(target, options);
            }
            disconnect() {
                this.stats.disconnect += 1;
                super.disconnect();
            }
        }
        vi.stubGlobal("MutationObserver", Tracking);
        return created;
    }

    it("shares one observer across marks and disconnects it when the last unmounts", () => {
        const created = trackObservers();
        const first = render(<PandianIcon />);
        const second = render(<PandianIcon size={16} />);
        expect(created).toHaveLength(1);
        expect(created[0].observe).toBe(1);

        first.unmount();
        expect(created[0].disconnect).toBe(0);
        second.unmount();
        expect(created[0].disconnect).toBe(1);
    });

    it("starts a fresh observer on re-mount, which still follows the theme", async () => {
        const created = trackObservers();
        render(<PandianIcon />).unmount();
        expect(created).toHaveLength(1);
        expect(created[0].disconnect).toBe(1);

        const { container } = render(<PandianIcon />);
        expect(created).toHaveLength(2);
        await act(async () => {
            document.documentElement.classList.add("dark");
        });
        expect(part(container, "arc").getAttribute("stroke")).toBe("#E2E8F0");
        await act(async () => {
            document.documentElement.classList.remove("dark");
        });
        expect(part(container, "arc").getAttribute("stroke")).toBe("#1F2A5A");
    });

    it("does not throw or update an unmounted mark when the theme changes", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        const { container, unmount } = render(<PandianIcon />);
        const arc = part(container, "arc");
        unmount();
        await act(async () => {
            document.documentElement.classList.add("dark");
        });
        expect(arc.getAttribute("stroke")).toBe("#1F2A5A");
        expect(errors).not.toHaveBeenCalled();
        errors.mockRestore();
    });

    it("ignores attribute changes other than the class", async () => {
        const { container } = render(<PandianIcon />);
        await act(async () => {
            document.documentElement.setAttribute("data-theme", "dark");
        });
        expect(part(container, "arc").getAttribute("stroke")).toBe("#1F2A5A");
        document.documentElement.removeAttribute("data-theme");
    });

    it("keeps a mounted tinted mark's tint when the theme flips", async () => {
        const { container } = render(<PandianIcon tint="sky" />);
        await act(async () => {
            document.documentElement.classList.add("dark");
        });
        expect(part(container, "arc").getAttribute("stroke")).toBe("#0284c7");
    });
});

describe("PandianIcon status precedence (AC2)", () => {
    const stroke = (container: HTMLElement) => part(container, "arc").getAttribute("stroke");
    const hubDot = (container: HTMLElement) => part(container, "hub-dot").getAttribute("fill");

    for (const theme of ["light", "dark"] as const) {
        describe(`${theme} theme`, () => {
            const setTheme = () => {
                if (theme === "dark") document.documentElement.classList.add("dark");
            };

            it("error beats done", () => {
                setTheme();
                const { container } = render(<PandianIcon done error />);
                expect(stroke(container)).toBe("#DC2626");
                expect(hubDot(container)).toBe("#7F1D1D");
            });

            it.each(PANDIAN_ICON_TINTS)("done beats the %s tint", (tint) => {
                setTheme();
                const { container } = render(<PandianIcon done tint={tint} />);
                expect(stroke(container)).toBe("#16A34A");
                expect(part(container, "ends").getAttribute("stroke")).toBe("#86EFAC");
            });

            it.each(PANDIAN_ICON_TINTS)("error beats the %s tint", (tint) => {
                setTheme();
                const { container } = render(<PandianIcon error tint={tint} spin />);
                expect(stroke(container)).toBe("#DC2626");
            });

            it("colours every navy part with the status colour, not just the arc", () => {
                setTheme();
                const { container } = render(<PandianIcon error />);
                for (const name of ["ring", "spoke"]) {
                    expect(part(container, name).getAttribute("stroke"), name).toBe("#DC2626");
                }
            });
        });
    }

    it("no tint uses red or green, so a tint never reads as error or done", () => {
        const statusColours = ["#dc2626", "#fca5a5", "#7f1d1d", "#16a34a", "#86efac", "#14532d"];
        for (const tint of PANDIAN_ICON_TINTS) {
            const { container, unmount } = render(<PandianIcon tint={tint} />);
            const colours = [
                part(container, "arc").getAttribute("stroke"),
                part(container, "ends").getAttribute("stroke"),
                part(container, "hub-dot").getAttribute("fill"),
            ].map(lower);
            for (const colour of colours) expect(statusColours, tint).not.toContain(colour);
            unmount();
        }
    });
});

describe("PandianIcon accessible name (AC3)", () => {
    it("treats an empty label as decorative, never role=img with an empty name", () => {
        const { container } = render(<PandianIcon label="" />);
        const svg = container.querySelector("svg")!;
        expect(svg.getAttribute("role")).toBeNull();
        expect(svg.getAttribute("aria-label")).toBeNull();
        expect(svg.getAttribute("aria-hidden")).toBe("true");
        expect(svg.getAttribute("focusable")).toBe("false");
        expect(screen.queryByRole("img")).toBeNull();
    });

    it("keeps a label with special characters verbatim", () => {
        const label = `Pandian <AI> & "co" — பாண்டியன் 'v2'`;
        const { container } = render(<PandianIcon label={label} />);
        expect(screen.getByRole("img", { name: label })).toBeInTheDocument();
        const svg = container.querySelector("svg")!;
        expect(svg.getAttribute("aria-hidden")).toBeNull();
        expect(svg.getAttribute("aria-label")).toBe(label);
        // The label is an attribute value only: no markup is injected.
        expect(container.querySelector("svg ai, svg title, svg text")).toBeNull();
    });

    it("names exactly one img and hides nothing inside it when labelled", () => {
        render(<PandianIcon label="Pandian" />);
        expect(screen.getAllByRole("img")).toHaveLength(1);
    });

    it("stays decorative when status or spin is set", () => {
        const { container } = render(<PandianIcon spin error />);
        expect(container.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    });

    it("switches between decorative and named on rerender", () => {
        const { container, rerender } = render(<PandianIcon />);
        rerender(<PandianIcon label="Pandian" />);
        expect(container.querySelector("svg")!.getAttribute("aria-hidden")).toBeNull();
        expect(screen.getByRole("img", { name: "Pandian" })).toBeInTheDocument();
        rerender(<PandianIcon />);
        expect(container.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
        expect(container.querySelector("svg")!.getAttribute("aria-label")).toBeNull();
    });
});
