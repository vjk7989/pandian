/**
 * The Word add-in's document picker calls a client engagement a matter: the
 * tab, its empty state and its rows say so, while the request still goes to
 * the projects API.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    getLibrary: vi.fn(),
    getLibraryFolderChildren: vi.fn(),
    getProjectDirectoryLevel: vi.fn(),
    failedUploadMessage: vi.fn(() => "Upload failed."),
    listProjects: vi.fn(),
    uploadStandaloneDocuments: vi.fn(),
}));
vi.mock("../../../word-addin/src/taskpane/api/pandianApi", () => api);
// The icons import add-in-only SVG aliases the web Vitest does not resolve.
vi.mock("../../../word-addin/src/taskpane/components/documents/DirectoryIcons", () => ({
    FileTypeIcon: () => null,
    ProjectSvgIcon: () => null,
    SubfolderSvgIcon: () => null,
}));
vi.mock("../../../word-addin/src/taskpane/lib/notify", () => ({
    reportFault: (_error: unknown, options: { fallback: string }) => ({
        message: options.fallback,
    }),
}));

// `as string`: Vite still sees the literal, but tsc does not follow it, so the
// add-in's UI graph (svg assets, dropdown primitives) stays out of the
// frontend type-check.
type ModalProps = { open: boolean; onClose: () => void; onSelect: () => void };
let AddDocumentsModal: ComponentType<ModalProps>;
beforeAll(async () => {
    ({ AddDocumentsModal } = (await import(
        "../../../word-addin/src/taskpane/components/documents/AddDocumentsModal" as string
    )) as { AddDocumentsModal: ComponentType<ModalProps> });
});

const WORD = /\bprojects?\b/i;

function renderModal() {
    return render(<AddDocumentsModal open onClose={() => {}} onSelect={() => {}} />);
}

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.getLibrary.mockResolvedValue({ folders: [], documents: [] });
    api.getProjectDirectoryLevel.mockResolvedValue({ folders: [], documents: [] });
    api.listProjects.mockResolvedValue([]);
});

describe("add-in document picker, matters", () => {
    it("names the tab Matters and no tab Projects", async () => {
        renderModal();
        expect(await screen.findByRole("button", { name: "Matters" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: WORD })).not.toBeInTheDocument();
    });

    it("says there are no matters yet when the list is empty", async () => {
        const user = userEvent.setup();
        renderModal();
        await user.click(await screen.findByRole("button", { name: "Matters" }));
        expect(await screen.findByText("No matters yet")).toBeInTheDocument();
        expect(api.listProjects).toHaveBeenCalled();
        expect(document.body.textContent ?? "").not.toMatch(WORD);
    });

    it("lists a matter by its own name, even one that contains the old word", async () => {
        api.listProjects.mockResolvedValue([
            { id: "p1", name: "Atlas Project Finance", documents: [] },
            { id: "p2", name: "Brightwater", documents: [] },
        ]);
        const user = userEvent.setup();
        renderModal();
        await user.click(await screen.findByRole("button", { name: "Matters" }));
        // A user's own matter name is their data, not our copy.
        expect(await screen.findByText("Atlas Project Finance")).toBeInTheDocument();
        expect(screen.getByText("Brightwater")).toBeInTheDocument();
    });

    it("says no matches, not no matters, when a search filters every matter out", async () => {
        api.listProjects.mockResolvedValue([{ id: "p1", name: "Atlas", documents: [] }]);
        const user = userEvent.setup();
        renderModal();
        await user.click(await screen.findByRole("button", { name: "Matters" }));
        await screen.findByText("Atlas");
        await user.type(screen.getByPlaceholderText("Search..."), "zzz-none");
        await waitFor(() => expect(screen.getByText("No matches found")).toBeInTheDocument());
        expect(screen.queryByText("No matters yet")).not.toBeInTheDocument();
    });

    it("shows a failure without the old word when matters cannot load", async () => {
        api.listProjects.mockRejectedValue(new Error("boom"));
        const user = userEvent.setup();
        renderModal();
        await user.click(await screen.findByRole("button", { name: "Matters" }));
        await waitFor(() =>
            expect(document.body.textContent ?? "").toMatch(/Failed to load/),
        );
        expect(document.body.textContent ?? "").not.toMatch(WORD);
    });
});
