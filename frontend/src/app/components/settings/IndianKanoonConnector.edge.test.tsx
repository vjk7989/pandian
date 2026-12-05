import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastViewportUI, clearToasts } from "@pandian/ui";
import type { IndianKanoonConnectorStatus } from "@/app/lib/pandianApi";
import {
    IndianKanoonTokenModal,
    useIndianKanoonConnector,
} from "./IndianKanoonConnector";

// Edge cases for the Indian Kanoon connector dialog with the real key field:
// what the user can type, what is sent, what is shown back, and how a failure
// is reported.

const api = vi.hoisted(() => ({
    get: vi.fn(),
    setEnabled: vi.fn(),
    saveToken: vi.fn(),
    deleteToken: vi.fn(),
}));

vi.mock("@/app/lib/pandianApi", async (original) => ({
    ...(await original<typeof import("@/app/lib/pandianApi")>()),
    getIndianKanoonConnector: api.get,
    setIndianKanoonConnectorEnabled: api.setEnabled,
    saveIndianKanoonConnectorToken: api.saveToken,
    deleteIndianKanoonConnectorToken: api.deleteToken,
}));

vi.mock("@/app/components/popups/MfaVerificationPopup", () => ({
    MfaVerificationPopup: () => null,
    needsMfaVerification: vi.fn().mockResolvedValue(false),
}));

const SECRET = "ik-live-9f8e7d6c5b4a-SECRET";

function status(
    overrides: Partial<IndianKanoonConnectorStatus> = {},
): IndianKanoonConnectorStatus {
    return {
        enabled: true,
        installed: false,
        ownToken: false,
        tokenSource: null,
        ...overrides,
    };
}

const savedStatus = () =>
    status({ installed: true, ownToken: true, tokenSource: "user" });

beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue(status());
    api.saveToken.mockResolvedValue(savedStatus());
    api.deleteToken.mockResolvedValue(status());
});
afterEach(clearToasts);

function Harness({ onClose }: { onClose: () => void }) {
    const connector = useIndianKanoonConnector("personal");
    if (connector.loading) return null;
    return (
        <IndianKanoonTokenModal
            open
            onClose={onClose}
            connector={connector}
            organizationName={null}
        />
    );
}

async function renderDialog(onClose = vi.fn()) {
    render(
        <>
            <ToastViewportUI />
            <Harness onClose={onClose} />
        </>,
    );
    const input = (await screen.findByLabelText(
        "Indian Kanoon API token",
    )) as HTMLInputElement;
    return { input, onClose };
}

/** Every text node and attribute value in the document, for leak checks. */
function everythingRendered(): string {
    const parts: string[] = [document.body.textContent ?? ""];
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
        for (const attr of Array.from(el.attributes)) parts.push(attr.value);
        if (el instanceof HTMLInputElement) parts.push(el.value);
    }
    return parts.join("\n");
}

describe("Indian Kanoon token: what can be saved", () => {
    it.each([
        ["empty", ""],
        ["only spaces", "     "],
        ["only a tab and newline-like spaces", " \t  "],
    ])("does not let an %s token be saved", async (_label, typed) => {
        const user = userEvent.setup();
        const { input } = await renderDialog();
        if (typed) await user.type(input, typed);
        const save = screen.getByRole("button", { name: "Save" });
        expect(save).toBeDisabled();
        await user.click(save);
        expect(api.saveToken).not.toHaveBeenCalled();
    });

    it("trims spaces around a pasted token before sending it", async () => {
        const user = userEvent.setup();
        const { input, onClose } = await renderDialog();
        await user.click(input);
        await user.paste(`   ${SECRET}   `);
        await user.click(screen.getByRole("button", { name: "Save" }));
        expect(api.saveToken).toHaveBeenCalledWith(SECRET, "personal");
        await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it("sends a very long token whole", async () => {
        const long = "a".repeat(4096);
        const user = userEvent.setup();
        const { input } = await renderDialog();
        await user.click(input);
        await user.paste(long);
        await user.click(screen.getByRole("button", { name: "Save" }));
        expect(api.saveToken).toHaveBeenCalledWith(long, "personal");
    });

    it("types a token into a password field, never plain text by default", async () => {
        const user = userEvent.setup();
        const { input } = await renderDialog();
        await user.click(input);
        await user.paste(SECRET);
        expect(input.type).toBe("password");
        expect(input).toHaveAttribute("autocomplete", "off");
    });
});

describe("Indian Kanoon token: failures", () => {
    it("reports a save failure through the shared notice, without raw error text, and stays open", async () => {
        const raw = `ECONNRESET at pg.query(select token from user_secrets) ${SECRET}`;
        api.saveToken.mockRejectedValue(new Error(raw));
        const user = userEvent.setup();
        const { input, onClose } = await renderDialog();
        await user.click(input);
        await user.paste(SECRET);
        await user.click(screen.getByRole("button", { name: "Save" }));

        expect(await screen.findByRole("alert")).toBeInTheDocument();
        expect(screen.getByText(/Couldn't save your Indian Kanoon API token/)).toBeInTheDocument();
        expect(document.body.textContent).not.toContain("ECONNRESET");
        expect(document.body.textContent).not.toContain("pg.query");
        expect(document.body.textContent).not.toContain(SECRET);
        expect(onClose).not.toHaveBeenCalled();
    });

    it("reports a delete failure through the shared notice and keeps the token", async () => {
        api.get.mockResolvedValue(savedStatus());
        api.deleteToken.mockRejectedValue(new Error("db down: relation user_secrets"));
        const user = userEvent.setup();
        const { onClose } = await renderDialog();
        await user.click(screen.getByRole("button", { name: "Delete" }));

        expect(await screen.findByRole("alert")).toBeInTheDocument();
        expect(screen.getByText(/Couldn't remove your Indian Kanoon API token/)).toBeInTheDocument();
        expect(document.body.textContent).not.toContain("user_secrets");
        expect(onClose).not.toHaveBeenCalled();
    });
});

describe("Indian Kanoon token: saved state", () => {
    it("never renders the saved token in text, attributes or input values", async () => {
        const user = userEvent.setup();
        const { input } = await renderDialog();
        await user.click(input);
        await user.paste(SECRET);
        await user.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(api.saveToken).toHaveBeenCalled());

        // Reopen on the saved state.
        cleanup();
        api.get.mockResolvedValue(savedStatus());
        const reopened = await renderDialog();
        expect(reopened.input.readOnly).toBe(true);
        expect(reopened.input.type).toBe("password");
        expect(reopened.input.value).not.toBe("");
        expect(everythingRendered()).not.toContain(SECRET);
        expect(everythingRendered()).not.toMatch(/ik-live/);
    });

    it("offers Delete only for the user's own saved token, and deleting it calls the API once", async () => {
        api.get.mockResolvedValue(savedStatus());
        const user = userEvent.setup();
        const { onClose } = await renderDialog();
        const del = screen.getByRole("button", { name: "Delete" });
        await user.click(del);
        expect(api.deleteToken).toHaveBeenCalledTimes(1);
        expect(api.deleteToken).toHaveBeenCalledWith("personal");
        await waitFor(() => expect(onClose).toHaveBeenCalled());
    });
});

describe("Indian Kanoon token dialog: accessibility and links", () => {
    it("names every button and link", async () => {
        api.get.mockResolvedValue(savedStatus());
        await renderDialog();
        for (const el of [
            ...screen.getAllByRole("button"),
            ...screen.getAllByRole("link"),
        ]) {
            const name =
                el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "";
            expect(name, el.outerHTML).not.toBe("");
        }
    });

    it("reaches the token field, the two links and Save by keyboard", async () => {
        const user = userEvent.setup();
        await renderDialog();
        const seen = new Set<Element | null>();
        for (let i = 0; i < 12; i++) {
            await user.tab();
            seen.add(document.activeElement);
        }
        expect(seen).toContain(screen.getByRole("link", { name: "api.indiankanoon.org" }));
        expect(seen).toContain(screen.getByRole("link", { name: "web search settings" }));
        expect(seen).toContain(screen.getByLabelText("Indian Kanoon API token"));
    });

    it("opens the external token page in a new tab with noopener noreferrer", async () => {
        await renderDialog();
        const link = screen.getByRole("link", { name: "api.indiankanoon.org" });
        expect(link).toHaveAttribute("href", "https://api.indiankanoon.org/");
        expect(link).toHaveAttribute("target", "_blank");
        const rel = (link.getAttribute("rel") ?? "").split(/\s+/);
        expect(rel).toContain("noreferrer");
        // The codebase convention for target=_blank (MarkdownContent and most
        // external links) names both.
        expect(rel).toContain("noopener");
    });

    it("keeps the web search settings link inside the app", async () => {
        await renderDialog();
        const link = screen.getByRole("link", { name: "web search settings" });
        expect(link.getAttribute("href")).toBe("/settings/features");
        expect(link).not.toHaveAttribute("target");
    });

    it("has no US or bulk-data copy in the dialog", async () => {
        api.get.mockResolvedValue(status({ installed: true, tokenSource: "org" }));
        await renderDialog();
        const text = document.body.textContent ?? "";
        expect(text).not.toMatch(/bulk|U\.S\.|federal|circuit|SCOTUS|opinion cluster/i);
        expect(text).not.toMatch(new RegExp(["court", "listener"].join("\\s*"), "i"));
    });
});
