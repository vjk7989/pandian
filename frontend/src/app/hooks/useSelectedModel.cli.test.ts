import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSelectedModel } from "./useSelectedModel";
import { CLI_MODELS, routerSelections as selectionsFromProfile } from "@pandian/client";
import type { ApiKeyState } from "../lib/pandianApi";

// No provider key at all: a CLI model must still be usable.
const noKeys = {
    claude: { configured: false, source: null },
    openai: { configured: false, source: null },
    gemini: { configured: false, source: null },
} as unknown as ApiKeyState;

const openaiKey = {
    ...noKeys,
    openai: { configured: true, source: "user" },
} as unknown as ApiKeyState;

const routerSelections = selectionsFromProfile({ openRouterModels: [] });

describe("useSelectedModel with local CLI models", () => {
    it.each(CLI_MODELS.map((m) => m.id))(
        "restores a saved chat model %s with no API key",
        (id) => {
            const { result } = renderHook(() =>
                useSelectedModel({ chatModel: id, apiKeys: noKeys, routerSelections }),
            );
            expect(result.current[0]).toBe(id);
        },
    );

    it("restores a profile last-selected cli model when the chat has none", () => {
        const { result } = renderHook(() =>
            useSelectedModel({
                selectionKey: "chat-1",
                chatModel: null,
                lastSelectedModel: "cli/gemini",
                apiKeys: noKeys,
            }),
        );
        expect(result.current[0]).toBe("cli/gemini");
    });

    it("restores it with unknown key state (fail open)", () => {
        const { result } = renderHook(() => useSelectedModel({ chatModel: "cli/agy" }));
        expect(result.current[0]).toBe("cli/agy");
    });

    it("survives a reload: a fresh hook mount reads the same saved value", () => {
        const sources = { selectionKey: "chat-1", chatModel: "cli/codex", apiKeys: noKeys };
        const first = renderHook(() => useSelectedModel(sources));
        expect(first.result.current[0]).toBe("cli/codex");
        first.unmount();
        const second = renderHook(() => useSelectedModel(sources));
        expect(second.result.current[0]).toBe("cli/codex");
    });

    it("waits for the chat's settings before falling back to a cli model", () => {
        const { result, rerender } = renderHook(
            (props: { chatModel?: string | null }) =>
                useSelectedModel({
                    selectionKey: "chat-1",
                    chatModel: props.chatModel,
                    lastSelectedModel: "cli/claude",
                    apiKeys: openaiKey,
                }),
            { initialProps: { chatModel: undefined } as { chatModel?: string | null } },
        );
        expect(result.current[0]).toBe("");
        rerender({ chatModel: "gpt-6-luna" });
        expect(result.current[0]).toBe("gpt-6-luna");
    });

    it.each(["cli/foo", "CLI/claude", "cli/Claude", " cli/claude", "cli/claude-opus-5-5", "cli/"])(
        "rejects the unknown saved id %j and falls back to last-selected",
        (id) => {
            const { result } = renderHook(() =>
                useSelectedModel({ chatModel: id, lastSelectedModel: "gpt-6-luna", apiKeys: openaiKey }),
            );
            expect(result.current[0]).toBe("gpt-6-luna");
        },
    );

    it("rejects an unknown cli id with no fallback to an empty selection", () => {
        const { result } = renderHook(() =>
            useSelectedModel({ chatModel: "cli/foo", lastSelectedModel: "CLI/codex", apiKeys: noKeys }),
        );
        expect(result.current[0]).toBe("");
    });

    it("accepts a manual cli selection and rejects an unknown one", () => {
        const { result } = renderHook(() => useSelectedModel({ apiKeys: noKeys }));
        act(() => result.current[1]("cli/codex"));
        expect(result.current[0]).toBe("cli/codex");
        act(() => result.current[1]("cli/foo"));
        expect(result.current[0]).toBe("");
        act(() => result.current[1]("CLI/claude"));
        expect(result.current[0]).toBe("");
    });

    it("keeps a manual cli selection when the saved sources change", () => {
        const { result, rerender } = renderHook(
            (props: { last: string }) =>
                useSelectedModel({ selectionKey: "chat-1", chatModel: null, lastSelectedModel: props.last, apiKeys: openaiKey }),
            { initialProps: { last: "gpt-6-luna" } },
        );
        act(() => result.current[1]("cli/claude"));
        rerender({ last: "gpt-6-astra" });
        expect(result.current[0]).toBe("cli/claude");
    });

    it("re-resolves when switching chats: a cli pick does not leak into the next chat", () => {
        const { result, rerender } = renderHook(
            (props: { key: string; chatModel: string | null }) =>
                useSelectedModel({
                    selectionKey: props.key,
                    chatModel: props.chatModel,
                    apiKeys: openaiKey,
                }),
            { initialProps: { key: "chat-1", chatModel: "gpt-6-luna" } },
        );
        act(() => result.current[1]("cli/claude"));
        expect(result.current[0]).toBe("cli/claude");
        rerender({ key: "chat-2", chatModel: "gpt-6-luna" });
        expect(result.current[0]).toBe("gpt-6-luna");
    });

    it("leaves non-cli behaviour unchanged: a keyless catalog model still falls back", () => {
        const { result } = renderHook(() =>
            useSelectedModel({ chatModel: "claude-opus-5-5", lastSelectedModel: "gpt-6-luna", apiKeys: openaiKey }),
        );
        expect(result.current[0]).toBe("gpt-6-luna");
    });

    it("never invents a cli model as the default", () => {
        const { result } = renderHook(() => useSelectedModel({ apiKeys: noKeys }));
        expect(result.current[0]).toBe("");
        const { result: withNulls } = renderHook(() =>
            useSelectedModel({ chatModel: null, lastSelectedModel: null, apiKeys: noKeys }),
        );
        expect(withNulls.current[0]).toBe("");
    });
});
