import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getWebSearchSettings,
  updateWebSearchSettings,
  type WebSearchSettingsResponse,
} from "@/app/lib/pandianApi";
import { notifyError, UserVisibleError } from "@/app/lib/userFacingError";
import { WebSearchSection } from "./WebSearchSection";

// Edge cases for Firecrawl in web search settings (W3). Unlike
// WebSearchSection.firecrawl.test.tsx, the real ApiKeyField is rendered so
// masking, removal failures and keyboard reach are exercised end to end.

vi.mock("@/app/lib/pandianApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/lib/pandianApi")>()),
  getWebSearchSettings: vi.fn(),
  updateWebSearchSettings: vi.fn(),
}));

vi.mock("@/app/lib/userFacingError", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/lib/userFacingError")>()),
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notifyInfo: vi.fn(),
}));

vi.mock("@/app/components/popups/MfaVerificationPopup", () => ({
  MfaVerificationPopup: () => null,
  needsMfaVerification: vi.fn().mockResolvedValue(false),
}));

const profile = vi.hoisted(() => ({
  // null: the profile (and so the key status) is still loading.
  status: null as Record<string, unknown> | null,
  updateApiKey: vi.fn(),
}));

vi.mock("@/app/contexts/UserProfileContext", async () => {
  const { apiKeyStateFromStatus: build } = await import("@/app/lib/apiKeyState");
  return {
    useUserProfile: () => ({
      profile: profile.status
        ? { apiKeys: build(profile.status as never) }
        : undefined,
      updateApiKey: profile.updateApiKey,
    }),
  };
});

const SELF_HOSTED_LINE = "Self-hosted Firecrawl configured — no key needed.";
const TOKEN = "fc-live-SECRET-0123456789";

const settingsWith = (
  overrides: Partial<WebSearchSettingsResponse> = {},
): WebSearchSettingsResponse => ({
  enabled: true,
  claude: "firecrawl",
  openai: "provider",
  other: "off",
  ...overrides,
});

const openMenu = (name: string) =>
  fireEvent(
    screen.getByRole("button", { name }),
    new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
  );

beforeEach(() => {
  profile.status = { claude: true, sources: { claude: "user" } };
  profile.updateApiKey.mockReset();
  profile.updateApiKey.mockResolvedValue(true);
  vi.mocked(notifyError).mockReset();
  vi.mocked(updateWebSearchSettings).mockReset();
  vi.mocked(getWebSearchSettings).mockReset();
  vi.mocked(getWebSearchSettings).mockResolvedValue(settingsWith());
});

describe("switching between search services", () => {
  it("replaces the Firecrawl key field with Brave's when Brave is chosen", async () => {
    vi.mocked(updateWebSearchSettings).mockResolvedValue(
      settingsWith({ claude: "brave" }),
    );
    render(<WebSearchSection />);
    expect(await screen.findByLabelText("Firecrawl API Key")).toBeInTheDocument();

    openMenu("Claude models");
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: /Brave Search/ }),
    );

    expect(await screen.findByLabelText("Brave Search API Key")).toBeInTheDocument();
    expect(screen.queryByLabelText("Firecrawl API Key")).toBeNull();
    expect(screen.queryByRole("link", { name: "firecrawl.dev" })).toBeNull();
  });

  it("drops the self-hosted line once Firecrawl is no longer chosen", async () => {
    profile.status = { claude: true, sources: { claude: "user" }, selfHostedFirecrawl: true };
    vi.mocked(updateWebSearchSettings).mockResolvedValue(
      settingsWith({ claude: "tavily" }),
    );
    render(<WebSearchSection />);
    expect(await screen.findByText(SELF_HOSTED_LINE)).toBeInTheDocument();

    openMenu("Claude models");
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Tavily/ }));

    expect(await screen.findByLabelText("Tavily API Key")).toBeInTheDocument();
    expect(screen.queryByText(SELF_HOSTED_LINE)).toBeNull();
  });

  it("keeps another chosen service's key field beside the self-hosted line", async () => {
    profile.status = { claude: true, sources: { claude: "user" }, selfHostedFirecrawl: true };
    vi.mocked(getWebSearchSettings).mockResolvedValue(settingsWith({ other: "brave" }));
    render(<WebSearchSection />);
    expect(await screen.findByText(SELF_HOSTED_LINE)).toBeInTheDocument();
    expect(screen.getByLabelText("Brave Search API Key")).toBeInTheDocument();
    expect(screen.queryByLabelText("Firecrawl API Key")).toBeNull();
    // The Brave field is not given the Firecrawl link.
    expect(screen.queryByRole("link", { name: "firecrawl.dev" })).toBeNull();
  });
});

describe("hosted Firecrawl without a key", () => {
  it("can be chosen, and then shows an empty key field and the link, not the self-hosted line", async () => {
    vi.mocked(getWebSearchSettings).mockResolvedValue(settingsWith({ claude: "provider" }));
    vi.mocked(updateWebSearchSettings).mockResolvedValue(settingsWith());
    render(<WebSearchSection />);

    await screen.findByRole("button", { name: "Claude models" });
    openMenu("Claude models");
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Firecrawl/ }));
    // Nothing blocks the choice today: it is saved, and the missing key is
    // shown as an empty field to fill in.
    expect(updateWebSearchSettings).toHaveBeenCalledWith({ claude: "firecrawl" });

    const input = (await screen.findByLabelText("Firecrawl API Key")) as HTMLInputElement;
    expect(input.value).toBe("");
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.getByRole("link", { name: "firecrawl.dev" })).toBeInTheDocument();
    expect(screen.queryByText(SELF_HOSTED_LINE)).toBeNull();
  });

  it("treats selfHostedFirecrawl: false like an absent flag", async () => {
    profile.status = { claude: true, sources: { claude: "user" }, selfHostedFirecrawl: false };
    render(<WebSearchSection />);
    expect(await screen.findByLabelText("Firecrawl API Key")).toBeInTheDocument();
    expect(screen.queryByText(SELF_HOSTED_LINE)).toBeNull();
  });
});

describe("a self-hosted Firecrawl next to a saved key", () => {
  // The backend sends the flag only while status.firecrawl is false, but a
  // saved key that is switched off reads exactly so: firecrawl false, source
  // "user". The section must still show the key field (and its Remove action):
  // the saved key has to stay visible and removable
  // from here, so a saved key takes precedence over the self-hosted line.
  it("shows the saved key's field, not the self-hosted line", async () => {
    profile.status = {
      claude: true,
      firecrawl: false,
      sources: { claude: "user", firecrawl: "user" },
      enabled: { firecrawl: false },
      selfHostedFirecrawl: true,
    };
    render(<WebSearchSection />);
    await screen.findByRole("button", { name: "Claude models" });
    expect(await screen.findByLabelText("Firecrawl API Key")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
  });
});

describe("the Firecrawl key field", () => {
  it("masks the key once it is saved: the token is in no text or attribute", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<WebSearchSection />);
    const input = (await screen.findByLabelText("Firecrawl API Key")) as HTMLInputElement;
    expect(input).toHaveAttribute("type", "password");

    await user.type(input, TOKEN);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(profile.updateApiKey).toHaveBeenCalledWith("firecrawl", TOKEN),
    );

    // The profile now reports the saved key.
    profile.status = {
      claude: true,
      firecrawl: true,
      sources: { claude: "user", firecrawl: "user" },
    };
    rerender(<WebSearchSection />);

    const masked = screen.getByLabelText("Firecrawl API Key") as HTMLInputElement;
    await waitFor(() => expect(masked.value).not.toContain(TOKEN));
    expect(masked).toHaveAttribute("type", "password");
    expect(masked.value).toMatch(/^x+$/);
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect(document.body.textContent).not.toContain(TOKEN);
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.value).not.toContain(TOKEN);
      }
    }
  });

  it("reports a failed removal through notifyError, never as raw text", async () => {
    profile.status = {
      claude: true,
      firecrawl: true,
      sources: { claude: "user", firecrawl: "user" },
    };
    const raw = new Error(
      'PGRST116 duplicate key value violates "user_api_keys_pkey" at /srv/app/store.ts:42',
    );
    profile.updateApiKey.mockRejectedValueOnce(raw);
    render(<WebSearchSection />);

    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(notifyError).toHaveBeenCalledWith(
        raw,
        expect.objectContaining({
          action: "remove your Firecrawl API Key",
          onRetry: expect.any(Function),
        }),
      ),
    );
    expect(profile.updateApiKey).toHaveBeenCalledWith("firecrawl", null);
    expect(document.body.textContent).not.toContain("PGRST116");
    expect(document.body.textContent).not.toContain("user_api_keys_pkey");
    // The field still shows a saved key.
    expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
  });

  it("reports a removal answered with false as a fixed, retryable sentence", async () => {
    profile.status = {
      claude: true,
      firecrawl: true,
      sources: { claude: "user", firecrawl: "user" },
    };
    profile.updateApiKey.mockResolvedValueOnce(false);
    render(<WebSearchSection />);

    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    const [error, options] = vi.mocked(notifyError).mock.calls[0];
    expect(error).toBeInstanceOf(UserVisibleError);
    expect((error as Error).message).toBe(
      "Pandian couldn't remove your Firecrawl API Key. The key is still saved.",
    );
    expect(options).toMatchObject({ action: "remove your Firecrawl API Key" });
  });
});

describe("keyboard and names", () => {
  it("opens the service menu and picks Firecrawl with the keyboard", async () => {
    profile.status = { claude: true, sources: { claude: "user" }, selfHostedFirecrawl: true };
    vi.mocked(getWebSearchSettings).mockResolvedValue(settingsWith({ claude: "provider" }));
    vi.mocked(updateWebSearchSettings).mockResolvedValue(settingsWith());
    const user = userEvent.setup();
    render(<WebSearchSection />);
    const trigger = await screen.findByRole("button", { name: "Claude models" });
    await waitFor(() => expect(trigger).toBeEnabled());

    trigger.focus();
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    const option = await screen.findByRole("menuitemradio", { name: /Firecrawl/ });
    expect(option).toHaveAccessibleName(expect.stringContaining("Firecrawl"));
    option.focus();
    await user.keyboard("{Enter}");

    await waitFor(() =>
      expect(updateWebSearchSettings).toHaveBeenCalledWith({ claude: "firecrawl" }),
    );
    expect(await screen.findByText(SELF_HOSTED_LINE)).toBeInTheDocument();
  });

  it("reaches the firecrawl.dev link by Tab, with a name and a focus ring", async () => {
    const user = userEvent.setup();
    render(<WebSearchSection />);
    const link = await screen.findByRole("link", { name: "firecrawl.dev" });
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link.className).toMatch(/focus-visible:ring/);

    for (let i = 0; i < 20 && document.activeElement !== link; i++) await user.tab();
    expect(link).toHaveFocus();
  });

  it("puts no control in the self-hosted line", async () => {
    profile.status = { claude: true, sources: { claude: "user" }, selfHostedFirecrawl: true };
    render(<WebSearchSection />);
    const line = await screen.findByText(SELF_HOSTED_LINE);
    const row = line.closest("[data-slot='settings-row']")!;
    expect(row.querySelectorAll("a, button, input, [tabindex]")).toHaveLength(0);
  });
});

describe("layout", () => {
  it("lets the Firecrawl description and the self-hosted line wrap at narrow width", async () => {
    profile.status = { claude: true, sources: { claude: "user" }, selfHostedFirecrawl: true };
    render(<WebSearchSection />);
    const description = await screen.findByText(
      /Web search and page reading via Firecrawl/,
    );
    const line = screen.getByText(SELF_HOSTED_LINE);
    for (const el of [description, line]) {
      // Nothing on the way up to the row forbids wrapping or clips the text.
      let node: HTMLElement | null = el;
      while (node && node.dataset.slot !== "settings-row") {
        expect(node.className).not.toMatch(/\b(truncate|whitespace-nowrap|line-clamp-\d)\b/);
        node = node.parentElement;
      }
      expect(node).not.toBeNull();
      expect(node!.className).toMatch(/\bmin-w-0\b/);
    }
    // The flex child holding the description can shrink below its content.
    expect(description.closest(".min-w-0")).not.toBeNull();
  });
});

describe("while the key status is loading", () => {
  it("shows no self-hosted line or key field until the keys arrive", async () => {
    profile.status = null;
    const { rerender } = render(<WebSearchSection />);
    await waitFor(() => expect(getWebSearchSettings).toHaveBeenCalled());
    // Settings have loaded; the keys have not.
    await act(async () => {});
    expect(screen.queryByText(SELF_HOSTED_LINE)).toBeNull();
    expect(screen.queryByLabelText("Firecrawl API Key")).toBeNull();
    expect(screen.queryByRole("link", { name: "firecrawl.dev" })).toBeNull();

    profile.status = { claude: true, sources: { claude: "user" }, selfHostedFirecrawl: true };
    rerender(<WebSearchSection />);
    expect(await screen.findByText(SELF_HOSTED_LINE)).toBeInTheDocument();
  });

  it("shows no self-hosted line while the settings are still loading", async () => {
    profile.status = { claude: true, sources: { claude: "user" }, selfHostedFirecrawl: true };
    vi.mocked(getWebSearchSettings).mockReturnValue(new Promise(() => {}));
    render(<WebSearchSection />);
    await waitFor(() => expect(getWebSearchSettings).toHaveBeenCalled());
    expect(screen.queryByText(SELF_HOSTED_LINE)).toBeNull();
    expect(screen.queryByLabelText("Firecrawl API Key")).toBeNull();
  });

  it("shows no self-hosted line when web search is off", async () => {
    profile.status = { claude: true, sources: { claude: "user" }, selfHostedFirecrawl: true };
    vi.mocked(getWebSearchSettings).mockResolvedValue(settingsWith({ enabled: false }));
    render(<WebSearchSection />);
    expect(await screen.findByRole("switch", { name: "Enable web search" })).not.toBeChecked();
    expect(screen.queryByText(SELF_HOSTED_LINE)).toBeNull();
  });
});
