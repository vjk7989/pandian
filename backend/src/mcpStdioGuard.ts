// Must be the first import of src/mcpStdio.ts. On a stdio MCP server stdout
// carries the protocol and nothing else: one stray line corrupts the stream.
// Anything that logs with console.log/info/debug (the backend logger, dotenv,
// a library) is sent to stderr instead, before any of it loads.

process.env.DOTENV_CONFIG_QUIET = "true";
process.env.SENTRY_ROLE ??= "job";

for (const method of ["log", "info", "debug"] as const) {
  console[method] = (...args: unknown[]) => console.error(...args);
}
