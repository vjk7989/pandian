import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPORT_URL } from "@pandian/client";
import SupportPage from "./page";

describe("SupportPage", () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal("fetch", fetchMock);
    });

    it("says issues are public, and names what not to put in one", () => {
        render(<SupportPage />);

        expect(screen.getByRole("heading", { name: "Support" })).toBeInTheDocument();
        expect(
            screen.getByText(
                /Issues are public: don.t include client names, case details or other confidential information\./,
            ),
        ).toBeInTheDocument();
    });

    it("links to a new GitHub issue in a new tab, without the opener", () => {
        render(<SupportPage />);

        const link = screen.getByRole("link", { name: "Open a GitHub issue" });
        expect(link).toHaveAttribute("href", `${SUPPORT_URL}/new`);
        expect(link).toHaveAttribute("target", "_blank");
        expect(link.getAttribute("rel")?.split(/\s+/)).toEqual(
            expect.arrayContaining(["noopener", "noreferrer"]),
        );
    });

    it("has no form, input or submit button, and sends nothing", () => {
        const { container } = render(<SupportPage />);

        expect(container.querySelector("form, input, textarea")).toBeNull();
        expect(screen.queryByRole("button")).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
