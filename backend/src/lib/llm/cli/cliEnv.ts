import type { CliName } from "./cliErrors";

// What a local CLI needs to find its own login and config. The backend's own
// environment (database, provider and storage secrets) is never passed on.
const BASE_NAMES = [
    "PATH",
    "Path",
    "PATHEXT",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "TMPDIR",
    "SystemRoot",
    "SYSTEMROOT",
    "ComSpec",
    "COMSPEC",
    "LANG",
    "LC_ALL",
    "XDG_CONFIG_HOME",
    // Network: a corporate proxy or CA the CLI must go through.
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
];

// Per CLI, only the variables that CLI's own login or config reads. Gemini's
// keys are the user's own, for this single-user local app.
const CLI_NAMES: Record<CliName, readonly string[]> = {
    claude: ["CLAUDE_CONFIG_DIR"],
    codex: ["CODEX_HOME"],
    gemini: [
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GOOGLE_CLOUD_PROJECT",
        "GOOGLE_APPLICATION_CREDENTIALS",
    ],
    agy: [],
};

/** The environment for `cli`, or just the shared base when none is named. */
export function cliEnv(cli?: CliName): Record<string, string> {
    const names = new Set([...BASE_NAMES, ...(cli ? CLI_NAMES[cli] : [])]);
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(process.env)) {
        if (
            value !== undefined &&
            (names.has(name) || (cli === "claude" && name.startsWith("CLAUDE_CODE_")))
        ) {
            env[name] = value;
        }
    }
    return env;
}
