const os = require("os");

// A downloaded local app must not silently pick up cloud credentials or
// reporting endpoints from the shell that launched it. Keep only OS settings
// needed by its bundled processes; all product configuration is explicit.
function localEnvironment(overrides = {}, inherited = process.env, platform = process.platform) {
  const win = platform === "win32";
  const keys = ["HOME", "PATH", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "USER", "LOGNAME", "SYSTEMROOT"];
  if (win) keys.push("USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "WINDIR", "COMSPEC", "PATHEXT", "SystemRoot", "SystemDrive");
  // Windows environment names are case-insensitive (Path vs PATH).
  const lookup = {};
  if (win) for (const name of Object.keys(inherited)) lookup[name.toUpperCase()] ??= name;
  const env = {};
  for (const key of keys) {
    const source = win ? lookup[key.toUpperCase()] : key;
    if (source !== undefined && typeof inherited[source] === "string") env[key.toUpperCase() === "SYSTEMROOT" && win ? "SystemRoot" : key] = inherited[source];
  }
  const result = {
    ...env,
    DOTENV_CONFIG_PATH: os.devNull,
    SENTRY_DISABLED: "true",
    NEXT_PUBLIC_SENTRY_DISABLED: "true",
    NEXT_TELEMETRY_DISABLED: "1",
  };
  if (!win) return { ...result, ...overrides };
  // An override replaces any existing key that matches ignoring case, and the
  // output keeps one spelling: the canonical name when known, else the override's.
  for (const [name, value] of Object.entries(overrides)) {
    const upper = name.toUpperCase();
    const canonical = keys.find((k) => k.toUpperCase() === upper) ?? name;
    for (const existing of Object.keys(result)) {
      if (existing.toUpperCase() === upper) delete result[existing];
    }
    result[win && upper === "SYSTEMROOT" ? "SystemRoot" : canonical] = value;
  }
  return result;
}

module.exports = { localEnvironment };
