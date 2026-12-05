"use client";

import React, { useSyncExternalStore } from "react";

/**
 * The Pandian mark: a navy ring with a 270-degree arc whose ends are saffron,
 * a 24-spoke wheel and a saffron hub. The geometry is that of
 * frontend/src/app/icon.svg (512 x 512), which is the single source of the
 * logo; keep the two in step.
 */
type IconPalette = {
    /** The arc, the ring and the spokes. */
    primary: string;
    /** The arc's end segments and the hub. */
    accent: string;
    /** The dot at the hub's centre. */
    hub: string;
};

const BRAND_PALETTE: IconPalette = {
    primary: "#1F2A5A",
    accent: "#F28C28",
    hub: "#1F2A5A",
};

// The navy parts would vanish on a dark surface, so they lighten; the saffron
// stays. The hub dot is a near-black slate, so it reads as a hole in the wheel.
const DARK_BRAND_PALETTE: IconPalette = {
    primary: "#E2E8F0",
    accent: "#F28C28",
    hub: "#0F172A",
};

const DONE_PALETTE: IconPalette = {
    primary: "#16A34A",
    accent: "#86EFAC",
    hub: "#14532D",
};

const ERROR_PALETTE: IconPalette = {
    primary: "#DC2626",
    accent: "#FCA5A5",
    hub: "#7F1D1D",
};

// Tints that tell several marks apart, such as subagents working side by
// side: Tailwind's 600 for the navy parts and 300 for the saffron ones. Red
// and green are left out so a tint never reads as an error or as done.
function tint(c300: string, c600: string): IconPalette {
    return { primary: c600, accent: c300, hub: c600 };
}

const TINT_PALETTES = {
    sky: tint("#7dd3fc", "#0284c7"),
    violet: tint("#c4b5fd", "#7c3aed"),
    amber: tint("#fcd34d", "#d97706"),
    pink: tint("#f9a8d4", "#db2777"),
    teal: tint("#5eead4", "#0d9488"),
    indigo: tint("#a5b4fc", "#4f46e5"),
} satisfies Record<string, IconPalette>;

export type PandianIconTint = keyof typeof TINT_PALETTES;

/** The tints in the order a list of marks should take them. */
export const PANDIAN_ICON_TINTS = Object.keys(TINT_PALETTES) as PandianIconTint[];

const CENTRE = 256;
const SPOKE_COUNT = 24;
const SPOKE_INNER = 34;
const SPOKE_OUTER = 146;

const round = (value: number) => Math.round(value * 10) / 10;

/** The wheel's spokes, 15 degrees apart from the hub to the ring. */
const SPOKES = Array.from({ length: SPOKE_COUNT }, (_, index) => {
    const angle = (index * 2 * Math.PI) / SPOKE_COUNT;
    const at = (radius: number) => ({
        x: round(CENTRE + radius * Math.cos(angle)),
        y: round(CENTRE + radius * Math.sin(angle)),
    });
    return { from: at(SPOKE_INNER), to: at(SPOKE_OUTER) };
});

// The mark is inline SVG, so the neutral-palette dark remapping in
// globals.css cannot reach it; it watches the document theme class itself.
// One observer serves every icon on the page. Targets that never set the
// class (the Word add-in) always read false and keep the brand colours.
const themeListeners = new Set<() => void>();
let themeObserver: MutationObserver | null = null;

function subscribeToTheme(listener: () => void): () => void {
    themeListeners.add(listener);
    if (!themeObserver && typeof MutationObserver !== "undefined") {
        themeObserver = new MutationObserver(() => {
            themeListeners.forEach((notify) => notify());
        });
        themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class"],
        });
    }

    return () => {
        themeListeners.delete(listener);
        if (themeListeners.size === 0) {
            themeObserver?.disconnect();
            themeObserver = null;
        }
    };
}

function readDarkTheme(): boolean {
    return (
        typeof document !== "undefined" &&
        document.documentElement.classList.contains("dark")
    );
}

function readDarkThemeOnServer(): boolean {
    return false;
}

function useDarkTheme(): boolean {
    return useSyncExternalStore(
        subscribeToTheme,
        readDarkTheme,
        readDarkThemeOnServer,
    );
}

export function PandianIcon({
    spin = false,
    done = false,
    error = false,
    tint: tintName,
    size = 24,
    style,
    label,
}: {
    spin?: boolean;
    done?: boolean;
    error?: boolean;
    /** A colour for the mark; the status palettes take precedence. */
    tint?: PandianIconTint;
    size?: number;
    style?: React.CSSProperties;
    /**
     * The mark's accessible name, for when it stands alone ("Pandian").
     * Left out, the mark is decorative: beside the wordmark or other text
     * that already names it.
     */
    label?: string;
}) {
    const darkTheme = useDarkTheme();
    const palette = error
        ? ERROR_PALETTE
        : done
          ? DONE_PALETTE
          : tintName
            ? TINT_PALETTES[tintName]
            : darkTheme
              ? DARK_BRAND_PALETTE
              : BRAND_PALETTE;
    const named = label
        ? ({ role: "img", "aria-label": label } as const)
        : ({ "aria-hidden": true, focusable: false } as const);

    return (
        <span
            className="shrink-0 inline-block animate-[spin_3s_linear_infinite] motion-reduce:animate-none"
            style={{
                animationPlayState: spin ? "running" : "paused",
                ...style,
            }}
        >
            <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 512 512"
                width={size}
                height={size}
                style={{ display: "block" }}
                {...named}
            >
                <g fill="none">
                    <path
                        data-part="arc"
                        stroke={palette.primary}
                        d="M479.17 311.64A230 230 0 1 1 200.36 32.87"
                        strokeWidth="28"
                    />
                    <circle
                        data-part="ring"
                        stroke={palette.primary}
                        cx={CENTRE}
                        cy={CENTRE}
                        r="146"
                        strokeWidth="12"
                    />
                    {SPOKES.map(({ from, to }, index) => (
                        <line
                            key={index}
                            data-part="spoke"
                            stroke={palette.primary}
                            x1={from.x}
                            y1={from.y}
                            x2={to.x}
                            y2={to.y}
                            strokeWidth="6"
                        />
                    ))}
                </g>
                <path
                    data-part="ends"
                    d="M486 256A230 230 0 0 1 479.17 311.64M200.36 32.87A230 230 0 0 1 256 26"
                    fill="none"
                    stroke={palette.accent}
                    strokeWidth="28"
                />
                <circle data-part="hub" cx={CENTRE} cy={CENTRE} r="30" fill={palette.accent} />
                <circle data-part="hub-dot" cx={CENTRE} cy={CENTRE} r="12" fill={palette.hub} />
            </svg>
        </span>
    );
}
