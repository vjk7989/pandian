// The CLI model layer: "cli/<name>" model ids run on a local CLI login, ahead
// of Pi and the AI SDK. Text only, so no tools. Add a backend by adding a
// case to `backendFor`.

import { ProviderConfigurationError } from "../providerErrors";
import type { CompleteProviderParams, StreamChatParams, StreamChatResult } from "../types";
import { completeClaudeCliText, streamClaudeCli } from "./claudeAgent";
import { completeGenericCli, streamGenericCli } from "./genericCli";

type CliBackend = {
    stream(params: StreamChatParams): Promise<StreamChatResult>;
    complete(params: CompleteProviderParams): Promise<string>;
};

const claude: CliBackend = { stream: streamClaudeCli, complete: completeClaudeCliText };
const generic = (cli: "codex" | "gemini" | "agy"): CliBackend => ({
    stream: (params) => streamGenericCli(cli, params),
    complete: (params) => completeGenericCli(cli, params),
});

function backendFor(model: string): CliBackend {
    const name = model.replace(/^cli\//, "");
    if (name.startsWith("claude")) return claude;
    if (name === "codex" || name === "gemini" || name === "agy") return generic(name);
    throw new ProviderConfigurationError("This CLI model is not supported.");
}

export const cliLayer = {
    async stream(params: StreamChatParams): Promise<StreamChatResult> {
        const backend = backendFor(params.model);
        if (params.requireTools) {
            throw new ProviderConfigurationError(
                "CLI models cannot use tools. Choose another model for this task.",
            );
        }
        return backend.stream(params);
    },
    async complete(params: CompleteProviderParams): Promise<string> {
        return backendFor(params.model).complete(params);
    },
};
