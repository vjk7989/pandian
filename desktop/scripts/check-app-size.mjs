// Fail when the packaged app (Mac .app, Windows win-unpacked or Linux linux-unpacked) outgrows its size budget, and print what
// each part takes, so a dependency or packaging change that bloats the
// download is noticed when it lands.
//
// Usage: node scripts/check-app-size.mjs [path/to/Pandian.app | path/to/win-unpacked | path/to/linux-unpacked]
// (default: the dist:local output for this OS). Sizes are disk usage in MiB, as
// `du -sm` reports them (file sizes on Windows). On Windows only, it also fails when
// a path under resources/local-stack is longer than MAX_PATH_LENGTH.
import fs from "node:fs";
import path from "node:path";

const desktop = path.join(import.meta.dirname, "..");
const defaultApp = process.platform === "win32"
  ? path.join(desktop, "dist", "win-unpacked")
  : process.platform === "linux"
  ? path.join(desktop, "dist", "linux-unpacked")
  : path.join(desktop, "dist", process.arch === "arm64" ? "mac-arm64" : "mac", "Pandian.app");
const app = path.resolve(process.argv[2] ?? defaultApp);
const isMac = fs.existsSync(path.join(app, "Contents"));
// win-unpacked and linux-unpacked share the layout; Linux has the `pandian` executable.
const isLinux = !isMac && fs.existsSync(path.join(app, "resources")) && fs.existsSync(path.join(app, "pandian"));
const isWin = !isMac && !isLinux && fs.existsSync(path.join(app, "resources"));
if (!isMac && !isWin && !isLinux) throw new Error(`No packaged app at ${app}; run dist:local first`);

const MiB = 1024 * 1024;
const resources = isMac ? path.join(app, "Contents", "Resources") : path.join(app, "resources");
// Budgets sit a little above the sizes measured when they were set (Mac total
// 743, backend 85, frontend 152, shell 1). Raise one deliberately, with the
// reason, when the app has to grow. Backend 115 (measured 110): Phase 2 adds
// the Claude Agent SDK runtime package (JS only, ADR-16), the MCP server and
// the India tools. Windows and Linux start from the Mac numbers (not yet measured).
const BUDGETS = {
  mac: { total: 780, backend: 115, frontend: 165 },
  win: { total: 780, backend: 115, frontend: 165 },
  linux: { total: 780, backend: 115, frontend: 165 },
}[isMac ? "mac" : isLinux ? "linux" : "win"];
// On Windows and Linux the Electron runtime is everything outside resources/, which the
// "Everything else" row below reports.
const PARTS = [
  ...(isMac ? [{ name: "Electron framework", dir: path.join(app, "Contents", "Frameworks") }] : []),
  { name: "Shell (app.asar)", dir: path.join(resources, "app.asar"), budget: 10 },
  { name: "Services (Postgres, PostgREST, GoTrue)", dir: path.join(resources, "local-stack", "bin") },
  { name: "Backend", dir: path.join(resources, "local-stack", "app", "backend"), budget: BUDGETS.backend },
  { name: "Frontend", dir: path.join(resources, "local-stack", "app", "frontend"), budget: BUDGETS.frontend },
];
const TOTAL_BUDGET = BUDGETS.total;
// Windows MAX_PATH allows 259 characters plus the terminator. The per-user
// NSIS install root is C:\Users\<user>\AppData\Local\Programs\pandian-desktop\
// (the folder is package.json "name", not productName): "C:\Users\" is 9, a
// SAM account name at most 20, and "\AppData\Local\Programs\pandian-desktop\"
// is 40, so the root takes at most 69. The longest path today is 187, so this
// passes with a 3-character margin: a known tight spot.
const MAX_PATH_LENGTH = 259 - (9 + 20 + 40); // 190

const counted = new Set();
function diskUsage(target) {
  // BigInt stats: Windows inode numbers can exceed 2^53 and collide as Numbers.
  const stat = fs.lstatSync(target, { throwIfNoEntry: false, bigint: true });
  const key = stat && `${stat.dev}:${stat.ino}`;
  if (!stat || counted.has(key)) return 0;
  counted.add(key);
  let bytes = stat.blocks === undefined ? Number(stat.size) : Number(stat.blocks) * 512;
  if (stat.isDirectory()) for (const entry of fs.readdirSync(target)) bytes += diskUsage(path.join(target, entry));
  return bytes;
}

const rows = PARTS.map((part) => ({ ...part, bytes: diskUsage(part.dir) }));
// The parts are counted already, so this walk adds only what lies outside them.
rows.push({ name: isMac ? "Everything else" : "Electron runtime (everything else)", bytes: diskUsage(app) });
rows.push({ name: "Total", bytes: rows.reduce((sum, row) => sum + row.bytes, 0), budget: TOTAL_BUDGET });

const over = rows.filter((row) => row.budget !== undefined && row.bytes / MiB > row.budget);
console.log(`Size of ${path.relative(process.cwd(), app) || app}`);
for (const row of rows) {
  const budget = row.budget === undefined ? "" : ` (budget ${row.budget})`;
  console.log(`  ${row.name.padEnd(40)} ${(row.bytes / MiB).toFixed(0).padStart(5)} MiB${budget}${over.includes(row) ? "  OVER" : ""}`);
}
// Paths under resources/local-stack, relative to the unpacked root, that risk
// Windows MAX_PATH once installed.
function longPaths(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const relative = path.relative(app, full).split(path.sep).join("/");
    if (relative.length > MAX_PATH_LENGTH) found.push(relative);
    if (entry.isDirectory()) longPaths(full, found);
  }
  return found;
}
const tooLong = isWin && fs.existsSync(path.join(resources, "local-stack"))
  ? longPaths(path.join(resources, "local-stack")).sort((a, b) => b.length - a.length)
  : [];
if (tooLong.length > 0) {
  console.error(`${tooLong.length} path(s) under resources/local-stack exceed ${MAX_PATH_LENGTH} characters; longest:`);
  for (const p of tooLong.slice(0, 10)) console.error(`  ${p.length} ${p}`);
}
if (over.length > 0) {
  console.error(`Over budget: ${over.map((row) => row.name).join(", ")}. Find what grew, or raise the budget in scripts/check-app-size.mjs with the reason.`);
}
if (over.length > 0 || tooLong.length > 0) process.exit(1);
