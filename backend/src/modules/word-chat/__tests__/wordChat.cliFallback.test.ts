// A Word chat uses tools, so a "cli/*" last-selected model (text only) must not
// become its model through the last-selected fallback.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../../../lib/supabase";

const mocks = vi.hoisted(() => ({
  getUserModelSettings: vi.fn(),
  resolveEffectiveChatModel: vi.fn(),
  persistLastSelectedChatModel: vi.fn(async () => null),
}));
vi.mock("../../user/user.service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getUserModelSettings: mocks.getUserModelSettings,
  persistLastSelectedChatModel: mocks.persistLastSelectedChatModel,
}));
vi.mock("../../../lib/modelSelection", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveEffectiveChatModel: mocks.resolveEffectiveChatModel,
}));
vi.mock("../../../lib/wordWorkspace", () => ({
  wordChatHasWorkspaceAttachments: async () => false,
}));

import { updateWordChatModel } from "../wordChat.service";

const table = (row: unknown) => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "update", "eq"]) q[m] = () => q;
  q.maybeSingle = () => Promise.resolve({ data: row, error: null });
  q.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: row, error: null }).then(resolve);
  return q;
};
const db = {
  from: (name: string) =>
    table(name === "word_documents" ? { id: "doc-row" } : { id: "chat-1", model: null, org_id: null }),
} as unknown as Db;

const args = {
  userId: "user-1",
  clientDocumentId: "doc-1",
  chatId: "chat-1",
  requestedModel: "claude-sonnet-5-5",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveEffectiveChatModel.mockResolvedValue({ ok: true, model: "claude-sonnet-5-5" });
});

describe("updateWordChatModel last-selected fallback", () => {
  it.each([
    ["a cli model", "cli/codex", null],
    ["an API model", "claude-sonnet-5-5", "claude-sonnet-5-5"],
  ])("passes %s to model resolution as %j", async (_label, lastSelected, expected) => {
    mocks.getUserModelSettings.mockResolvedValue({
      api_keys: {},
      last_selected_chat_model: lastSelected,
    });

    await updateWordChatModel(db, args);

    expect(mocks.resolveEffectiveChatModel).toHaveBeenCalledWith(
      expect.objectContaining({ lastSelectedModel: expected }),
    );
  });
});
