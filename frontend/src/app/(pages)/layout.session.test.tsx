import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import PandianLayout from "./layout";

const state = vi.hoisted(() => ({
    auth: {} as Record<string, unknown>,
    push: vi.fn(),
    replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({
    usePathname: () => "/projects",
    useRouter: () => ({ push: state.push, replace: state.replace }),
}));
vi.mock("@/app/contexts/AuthContext", () => ({ useAuth: () => state.auth }));
vi.mock("@/app/contexts/ChatHistoryContext", () => ({
    ChatHistoryProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/app/components/shared/AppSidebar", () => ({ AppSidebar: () => <aside>Sidebar</aside> }));

beforeEach(() => vi.clearAllMocks());

it("renders its children when the session names the local user", () => {
    state.auth = { authLoading: false, isAuthenticated: true, retrySession: vi.fn() };
    render(<PandianLayout><p>Workspace</p></PandianLayout>);
    expect(screen.getByText("Workspace")).toBeInTheDocument();
});

it("shows a retry state, not a redirect, when the session check fails", () => {
    const retrySession = vi.fn(async () => null);
    state.auth = { authLoading: false, isAuthenticated: false, retrySession };
    render(<PandianLayout><p>Workspace</p></PandianLayout>);
    expect(screen.queryByText("Workspace")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retrySession).toHaveBeenCalledOnce();
    expect(state.push).not.toHaveBeenCalled();
    expect(state.replace).not.toHaveBeenCalled();
});
