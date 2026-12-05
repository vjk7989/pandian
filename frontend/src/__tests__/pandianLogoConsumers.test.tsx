import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SiteLogo } from "@/app/components/site-logo";
import { SidebarLogo } from "@/app/components/shared/SidebarLogo";
import { OnboardingShell } from "@/app/components/auth/OnboardingShell";
import { ResponseStatus } from "@/app/components/assistant/message/ResponseStatus";
import { ResponseStatus as AddinResponseStatus } from "../../../word-addin/src/taskpane/components/assistant/message/ResponseStatus";
import { WordAddinLogo } from "../../../word-addin/src/taskpane/components/shell/WordAddinLogo";

// AC1/AC2/AC3 at the call sites: every place that draws the logo renders
// exactly one Pandian mark (the real PandianIcon, not a mock), at the size it
// had before L3 (HEAD's sizes, unchanged), decorative beside the wordmark.
vi.mock("@/app/lib/pandianApi", () => ({ getOrgLogo: vi.fn() }));

const marks = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("svg")).filter(
        (svg) => svg.querySelectorAll('[data-part="spoke"]').length === 24,
    );

function expectOneMark(container: HTMLElement, size: number) {
    expect(container.querySelectorAll("svg")).toHaveLength(1);
    const [mark] = marks(container);
    expect(mark, "a Pandian mark").toBeTruthy();
    expect(mark.getAttribute("width")).toBe(String(size));
    expect(mark.getAttribute("height")).toBe(String(size));
    expect(mark.getAttribute("viewBox")).toBe("0 0 512 512");
    return mark;
}

describe("SiteLogo (web header)", () => {
    it.each([
        ["sm", 20],
        ["md", 22],
        ["lg", 30],
        ["xl", 48],
    ] as const)("size %s draws one decorative mark at %ipx beside the wordmark", (size, px) => {
        const { container } = render(<SiteLogo size={size} />);
        const mark = expectOneMark(container, px);
        expect(mark.getAttribute("aria-hidden")).toBe("true");
        expect(screen.queryByRole("img")).toBeNull();
        expect(screen.getByRole("heading", { name: "Pandian" })).toBeInTheDocument();
    });

    it("defaults to md (22px) and still draws one mark as a link", () => {
        const { container } = render(<SiteLogo asLink />);
        expectOneMark(container, 22);
        expect(screen.getByRole("link", { name: "Pandian" })).toBeInTheDocument();
    });
});

describe("SidebarLogo (web sidebar)", () => {
    it("draws one decorative mark at the default 16px in the personal workspace", () => {
        const { container } = render(<SidebarLogo organization={null} />);
        const mark = expectOneMark(container, 16);
        expect(mark.getAttribute("aria-hidden")).toBe("true");
    });

    it("passes a custom size through", () => {
        const { container } = render(<SidebarLogo organization={null} size={20} />);
        expectOneMark(container, 20);
    });
});

describe("OnboardingShell (onboarding header)", () => {
    it("draws the site logo's lg mark once (30px)", () => {
        const { container } = render(
            <OnboardingShell step="Step 1 of 3" title="Your profile">
                <p>body</p>
            </OnboardingShell>,
        );
        expectOneMark(container, 30);
        expect(screen.getByRole("link", { name: "Pandian" })).toBeInTheDocument();
    });
});

describe("WordAddinLogo (Word add-in)", () => {
    it.each([
        ["md", 22],
        ["lg", 30],
    ] as const)("size %s draws one decorative mark at %ipx", (size, px) => {
        const { container } = render(<WordAddinLogo size={size} />);
        const mark = expectOneMark(container, px);
        expect(mark.getAttribute("aria-hidden")).toBe("true");
        expect(screen.getByText("Pandian")).toBeInTheDocument();
    });
});

describe.each([
    ["web", ResponseStatus],
    ["add-in", AddinResponseStatus],
] as const)("ResponseStatus (%s status mark)", (_, Status) => {
    it.each([null, "active", "error"] as const)(
        "status %s draws one 22px mark",
        (status) => {
            const { container } = render(<Status status={status} />);
            expectOneMark(container, 22);
        },
    );

    it("is the brand mark while idle, red on error, and spins only while active", () => {
        const { container, rerender } = render(<Status status={null} />);
        const arc = () => container.querySelector('[data-part="arc"]')!.getAttribute("stroke");
        const wrapper = () => container.querySelector("svg")!.parentElement as HTMLElement;
        expect(arc()).toBe("#1F2A5A");
        expect(wrapper().style.animationPlayState).toBe("paused");
        rerender(<Status status="active" />);
        expect(arc()).toBe("#1F2A5A");
        expect(wrapper().style.animationPlayState).toBe("running");
        rerender(<Status status="error" />);
        expect(arc()).toBe("#DC2626");
        expect(wrapper().style.animationPlayState).toBe("paused");
    });

    it("does not pass the removed `pandian` prop through to the DOM", () => {
        const { container } = render(<Status status="active" />);
        expect(container.innerHTML).not.toMatch(/pandian=/i);
    });
});
