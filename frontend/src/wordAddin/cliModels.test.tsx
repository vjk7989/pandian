/**
 * The local coding CLIs (cli/*) are a web chat composer extra. The Word
 * add-in runs a tool-using assistant, so its picker, its allow-list and its
 * saved-selection hook must never take one; and the backend must accept every
 * id the web picker offers (catalogParity.test.ts keeps the rest aligned).
 */
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
    CLI_MODELS,
    MODELS,
    isAllowedModelId,
    type ModelOption,
} from "@pandian/client";
import { reasoningLevelsForModel } from "@pandian/ui";
import {
    reasoningLevelsForModel as backendReasoningLevels,
    resolveModel,
} from "../../../backend/src/lib/llm/models";
import type { ApiKeyStatus } from "../../../word-addin/src/taskpane/types";

const captured = vi.hoisted(() => ({ models: null as ModelOption[] | null }));

vi.mock("@pandian/ui", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@pandian/ui")>();
    return {
        ...actual,
        ModelToggleUI: (props: { models: ModelOption[] }) => {
            captured.models = props.models;
            return null;
        },
    };
});
vi.mock("../../../word-addin/src/taskpane/api/pandianApi", () => ({
    getOllamaModels: () => Promise.resolve([]),
}));

import { ModelToggle as AddinModelToggle } from "../../../word-addin/src/taskpane/components/assistant/ModelToggle";
import { useSelectedModel as useAddinSelectedModel } from "../../../word-addin/src/taskpane/hooks/useSelectedModel";

const CLI_IDS = CLI_MODELS.map((m) => m.id);

describe("Word add-in and local CLI models", () => {
    it.each(CLI_IDS)("isAllowedModelId rejects %s", (id) => {
        expect(isAllowedModelId(id)).toBe(false);
    });

    it.each([
        ["unknown key status (fail open)", null],
        ["no keys", {} as ApiKeyStatus],
    ] as const)("offers no cli model in the picker (%s)", async (_name, keyStatus) => {
        captured.models = null;
        render(
            <AddinModelToggle
                value=""
                onChange={vi.fn()}
                keyStatus={keyStatus}
                routerSelections={null}
            />,
        );
        await waitFor(() => expect(captured.models).not.toBeNull());
        expect(captured.models!.some((m) => m.id.startsWith("cli/"))).toBe(false);
        expect(captured.models!.some((m) => m.group === "Local coding CLIs")).toBe(false);
    });

    it("still offers the catalog when key status is unknown", async () => {
        captured.models = null;
        render(<AddinModelToggle value="" onChange={vi.fn()} keyStatus={null} routerSelections={null} />);
        await waitFor(() => expect(captured.models).not.toBeNull());
        expect(captured.models!.map((m) => m.id)).toEqual(MODELS.map((m) => m.id));
    });

    it.each(CLI_IDS)(
        "falls back from a saved chat model %s to the profile's last-selected",
        (id) => {
            const { result } = renderHook(() =>
                useAddinSelectedModel({
                    sessionKey: 1,
                    chatModel: id,
                    lastSelectedModel: "claude-sonnet-5-5",
                    apiKeyStatus: null,
                }),
            );
            expect(result.current[0]).toBe("claude-sonnet-5-5");
        },
    );

    it("does not pick up a cli model shared from the web profile's last selection", () => {
        const { result } = renderHook(() =>
            useAddinSelectedModel({
                sessionKey: 1,
                chatModel: null,
                lastSelectedModel: "cli/claude",
                apiKeyStatus: null,
            }),
        );
        expect(result.current[0]).toBe("");
        expect(result.current[2]).toBe(true);
    });

    it("rejects a manual cli selection", () => {
        const { result } = renderHook(() =>
            useAddinSelectedModel({ sessionKey: 1, chatModel: null, apiKeyStatus: null }),
        );
        act(() => result.current[1]("cli/codex"));
        expect(result.current[0]).toBe("");
    });
});

describe("cli model parity with the backend", () => {
    it.each(CLI_IDS)("backend resolveModel accepts %s unchanged", (id) => {
        expect(resolveModel(id, "fallback")).toBe(id);
    });

    it("backend resolveModel leaves every non-cli catalog id unchanged", () => {
        for (const { id } of MODELS) {
            expect(resolveModel(id, "fallback")).toBe(id);
        }
    });

    it.each(["CLI/claude", "cli/", "cli/Claude", "cli/claude code", "cli/-x"])(
        "backend resolveModel rejects the malformed %j",
        (id) => {
            expect(resolveModel(id, "fallback")).toBe("fallback");
        },
    );

    it.each(CLI_IDS)("agrees with the backend on reasoning levels for %s", (id) => {
        expect(reasoningLevelsForModel(id)).toEqual(backendReasoningLevels(id));
        expect(reasoningLevelsForModel(id)).toEqual(["none"]);
    });
});
