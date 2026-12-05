# Model backends

Pandian runs the assistant on a model you choose. Besides the usual cloud
providers (Anthropic, Google, OpenAI and others, with your own API key) and
local models through Ollama, it can use an OpenAI-compatible endpoint and the
coding CLIs you already have signed in to on your machine.

## OpenAI-compatible endpoint

Any service that implements `POST {base URL}/chat/completions` works: a LiteLLM
proxy, vLLM, Groq, Together, Fireworks, DeepSeek and similar. Add it under
**Settings > API Keys** with the endpoint's API key and its base URL (for
example `https://llm.example.com/v1`). Models are listed from
`GET {base URL}/models` when the endpoint offers it; otherwise type the model
IDs. Model IDs look like `custom/<model>`.

The base URL must be public `https`, and every request goes through the same
guarded fetch as custom MCP connectors, which refuses loopback, private and
cloud-metadata addresses. An endpoint on a private network belongs in
`PANDIAN_MODEL_CONFIG_JSON`. Details are in
[Direct provider models](direct-provider-models.md#google-vertex-ai-azure-ai-foundry-xai-and-custom-endpoints)
and [Configured models](configured-models.md).

## Local coding CLIs

Pandian can answer with a coding CLI that is installed and signed in on the
machine that runs the Pandian backend. They appear in the model picker under
their own group, with these IDs:

| Model ID | CLI | Picker label |
| --- | --- | --- |
| `cli/claude` | Claude Code | Claude Code (local login) |
| `cli/codex` | Codex CLI | Codex CLI (local) |
| `cli/gemini` | Gemini CLI | Gemini CLI (local) |
| `cli/agy` | Antigravity CLI | Antigravity CLI (local) |

Limits that apply to all of them:

- **Text only, no tools.** A CLI model answers from the conversation. It cannot
  search Indian Kanoon, check citations, read your documents with the
  assistant's tools, or edit documents. Where a task needs tools, Pandian
  tells you to choose another model. Use a CLI model for drafting and
  discussion, and a normal model for research.
- **Your own login and cost.** Requests run on the CLI's own account, plan and
  usage limits. Pandian stores no key for them.
- **Fixed behaviour.** Pandian runs a fixed command with the prompt on standard
  input, in a temporary directory, with a limited environment. Nothing you type
  becomes a command-line argument. If a CLI is missing, not signed in, or rate
  limited, Pandian shows a fixed message, never the CLI's own output.

### Claude Code (`cli/claude`)

`cli/claude` uses the `claude` program you have installed and signed in to
(`claude` on your `PATH`), through the official Claude Agent SDK. Install
Claude Code and sign in once with `claude`; without it you get the message
"Claude Code is not installed on this computer".

The packaged desktop app does not ship a Claude Code binary (it would add
about 340 MiB), so on the desktop `cli/claude` always needs your own installed
and signed-in Claude Code. Web and Docker installs fall back to the SDK's own
binary if no `claude` is found on `PATH`; that binary has no login, so under
Docker Compose `cli/claude` finds Claude Code but answers "not signed in".
On Windows only a `claude.exe` on `PATH` is used; an npm `.cmd` shim is skipped.

`cli/claude` uses the CLI's default model. `cli/<name>` for another name starting
with `claude` (for example `cli/claude-sonnet`) passes `<name>` to the CLI as the
model.

### Codex, Gemini and Antigravity

- **`cli/codex`** runs `codex exec` read-only and ephemeral (no writes, no session
  files), reading the conversation from standard input. The flags were
  checked against `codex-cli` 0.147.0.
- **`cli/gemini`** and **`cli/agy`** run `gemini -p` and `agy -p`. Their flags come from the
  tools' documentation and have not been tested here against the real
  programs; if one fails on your machine, check it runs headless with `-p`.

The CLI must be on the `PATH` of the backend process. Under Docker Compose the
backend runs in a container, which does not have your host's CLIs: use the
desktop app or run the backend directly on the host for these models.
