import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getWebSearchSettings,
  updateWebSearchSettings,
} from "@/app/lib/pandianApi";
import { apiKeyStateFromStatus } from "@/app/lib/apiKeyState";
import { WebSearchSection } from "./WebSearchSection";

vi.mock("@/app/lib/pandianApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/lib/pandianApi")>()),
  getWebSearchSettings: vi.fn(),
  updateWebSearchSettings: vi.fn(),
}));

const profile = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  updateApiKey: vi.fn(),
}));

vi.mock("@/app/contexts/UserProfileContext", async () => {
  const { apiKeyStateFromStatus: build } = await import("@/app/lib/apiKeyState");
  return {
    useUserProfile: () => ({
      profile: { apiKeys: build(profile.status as never) },
      updateApiKey: profile.updateApiKey,
    }),
  };
});

// The key field has its own tests; here it shows whether a key is saved and
// hands its two actions to the section.
vi.mock("@/app/components/settings/ApiKeyField", () => ({
  ApiKeyField: ({
    label,
    hasSavedKey,
    onSave,
    onRemove,
  }: {
    label: string;
    hasSavedKey: boolean;
    onSave: (value: string) => Promise<boolean>;
    onRemove: () => Promise<boolean>;
  }): ReactNode => (
    <div>
      <span>{label}</span>
      <span data-testid="key-state">{hasSavedKey ? "saved" : "missing"}</span>
      <button type="button" onClick={() => void onSave(" fc-new ")}>
        Save {label}
      </button>
      <button type="button" onClick={() => void onRemove()}>
        Remove {label}
      </button>
    </div>
  ),
}));

const CHOSEN = {
  enabled: true,
  claude: "firecrawl",
  openai: "provider",
  other: "off",
} as const;

beforeEach(() => {
  profile.status = { claude: true, sources: { claude: "user" } };
  profile.updateApiKey.mockReset();
  profile.updateApiKey.mockResolvedValue(true);
  vi.mocked(updateWebSearchSettings).mockReset();
  vi.mocked(getWebSearchSettings).mockResolvedValue(CHOSEN);
});

describe("Firecrawl in web search settings", () => {
  it("is listed as a choice with its description", async () => {
    vi.mocked(getWebSearchSettings).mockResolvedValue({ ...CHOSEN, claude: "provider" });
    render(<WebSearchSection />);
    const trigger = await screen.findByRole("button", { name: "Claude models" });
    fireEvent(trigger, new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    const options = (await screen.findAllByRole("menuitemradio")).map((o) => o.textContent);
    expect(options.some((o) => o?.startsWith("Firecrawl"))).toBe(true);
  });

  it("asks for a key, links to firecrawl.dev, and saves and removes it", async () => {
    render(<WebSearchSection />);
    expect(await screen.findByText("Firecrawl API Key")).toBeInTheDocument();
    // The chosen service's description sits under its row.
    expect(
      screen.getByText(/Web search and page reading via Firecrawl .* your own self-hosted Firecrawl./),
    ).toBeInTheDocument();
    expect(screen.getByTestId("key-state")).toHaveTextContent("missing");
    const link = screen.getByRole("link", { name: "firecrawl.dev" });
    expect(link).toHaveAttribute("href", "https://firecrawl.dev");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link).toHaveAttribute("target", "_blank");

    fireEvent.click(screen.getByRole("button", { name: "Save Firecrawl API Key" }));
    await waitFor(() => expect(profile.updateApiKey).toHaveBeenCalledWith("firecrawl", "fc-new"));
    fireEvent.click(screen.getByRole("button", { name: "Remove Firecrawl API Key" }));
    await waitFor(() => expect(profile.updateApiKey).toHaveBeenCalledWith("firecrawl", null));
  });

  it("shows a saved key as saved, never the key itself", async () => {
    profile.status = { claude: true, firecrawl: true, sources: { claude: "user", firecrawl: "user" } };
    render(<WebSearchSection />);
    expect(await screen.findByTestId("key-state")).toHaveTextContent("saved");
    expect(document.body.textContent).not.toContain("fc-");
  });

  it("says a self-hosted Firecrawl needs no key, instead of asking for one", async () => {
    profile.status = { claude: true, selfHostedFirecrawl: true };
    render(<WebSearchSection />);
    expect(
      await screen.findByText("Self-hosted Firecrawl configured — no key needed."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Firecrawl API Key")).toBeNull();
    expect(screen.queryByTestId("key-state")).toBeNull();
  });

  it("still lets Firecrawl be chosen without a key when it is self-hosted", async () => {
    profile.status = { claude: true, selfHostedFirecrawl: true };
    vi.mocked(getWebSearchSettings).mockResolvedValue({ ...CHOSEN, claude: "provider" });
    vi.mocked(updateWebSearchSettings).mockResolvedValue(CHOSEN);
    render(<WebSearchSection />);
    const trigger = await screen.findByRole("button", { name: "Claude models" });
    fireEvent(trigger, new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Firecrawl/ }));
    expect(updateWebSearchSettings).toHaveBeenCalledWith({ claude: "firecrawl" });
  });
});

describe("the self-hosted flag in the key state", () => {
  it("is read from the status for Firecrawl only", () => {
    const state = apiKeyStateFromStatus({ selfHostedFirecrawl: true } as never);
    expect(state.firecrawl.selfHosted).toBe(true);
    expect(state.brave.selfHosted).toBeUndefined();
    expect(apiKeyStateFromStatus({} as never).firecrawl.selfHosted).toBeUndefined();
    expect(apiKeyStateFromStatus({ selfHostedFirecrawl: false } as never).firecrawl.selfHosted).toBeUndefined();
  });
});
