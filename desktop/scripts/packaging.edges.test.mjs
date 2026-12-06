// Edge cases for local (self-contained) packaging on Windows and Mac:
// package-desktop's script sequence, check-app-size's layouts and path guard,
// and the electron-builder / package.json wiring.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const desktop = path.join(import.meta.dirname, "..");
const sizeScript = path.join(import.meta.dirname, "check-app-size.mjs");
const packageScript = path.join(import.meta.dirname, "package-desktop.mjs");
const MiB = 1024 * 1024;
const LIMIT = 190;

const tempRoot = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const runSize = (root) => spawnSync(process.execPath, [sizeScript, root], { encoding: "utf8" });

// Writes real bytes: check-app-size measures allocated blocks, and a sparse
// file (ftruncate) allocates none on APFS.
const CHUNK = Buffer.alloc(MiB, 1);
function writeSized(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, "w");
  for (let left = bytes; left > 0; left -= CHUNK.length) fs.writeSync(fd, CHUNK, 0, Math.min(left, CHUNK.length));
  fs.closeSync(fd);
}

// A win-unpacked tree whose single file sits at `relative` (with `/`
// separators) below the root.
function winTreeWithFile(relative) {
  const root = tempRoot("edge-");
  fs.mkdirSync(path.join(root, "resources", "local-stack", "app", "backend"), { recursive: true });
  const file = path.join(root, ...relative.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "x");
  return root;
}

// A relative path of exactly `length` characters under `prefix`, built from
// directory segments of at most 40 characters and a file name.
function pathOfLength(prefix, length) {
  let rest = length - prefix.length;
  const parts = [];
  while (rest > 41) {
    parts.push("d".repeat(40));
    rest -= 41;
  }
  parts.push("f".repeat(rest));
  const relative = prefix + parts.join("/");
  assert.equal(relative.length, length);
  return relative;
}

const STACK = "resources/local-stack/app/backend/";

// --- check-app-size: the 190-character guard -------------------------------

test("a local-stack path of exactly 190 characters passes", () => {
  const root = winTreeWithFile(pathOfLength(STACK, LIMIT));
  const result = runSize(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /exceed/);
});

test("a local-stack path of 191 characters fails and is printed with its length", () => {
  const relative = pathOfLength(STACK, LIMIT + 1);
  const root = winTreeWithFile(relative);
  const result = runSize(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /1 path\(s\) under resources\/local-stack exceed 190 characters/);
  assert.ok(result.stderr.includes(`  191 ${relative}`), result.stderr);
});

// On POSIX a backslash is not a separator, so the backslash spelling names a different path.
test("backslash and slash spellings of the app path give the same report, with `/` separators", { skip: process.platform === "win32" ? false : "backslash is a path separator on Windows only" }, () => {
  const relative = pathOfLength(STACK, LIMIT + 1);
  const root = winTreeWithFile(relative);
  const backslashed = runSize(root.split("/").join("\\"));
  const slashed = runSize(root.split("\\").join("/"));
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(backslashed.status, 1);
  assert.equal(slashed.status, 1);
  assert.equal(backslashed.stderr, slashed.stderr);
  const listed = backslashed.stderr.split("\n").filter((line) => /^ {2}\d+ /.test(line));
  assert.ok(listed.length > 0);
  for (const line of listed) {
    assert.doesNotMatch(line, /\\/);
    const [, count, p] = line.match(/^ {2}(\d+) (.*)$/);
    assert.equal(Number(count), p.length, "printed length matches the `/`-separated path");
  }
});

test("lists the longest offenders first and at most ten", () => {
  const root = tempRoot("edge-");
  const backend = path.join(root, "resources", "local-stack", "app", "backend");
  const deep = path.join(backend, ...Array(3).fill("d".repeat(40)));
  fs.mkdirSync(deep, { recursive: true });
  // 12 files whose names make paths of 191..202 characters.
  const base = `${STACK}${Array(3).fill("d".repeat(40)).join("/")}/`.length;
  for (let i = 0; i < 12; i += 1) fs.writeFileSync(path.join(deep, "f".repeat(191 - base + i)), "x");
  const result = runSize(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 1);
  const lengths = result.stderr.split("\n").filter((line) => /^ {2}\d+ /.test(line)).map((line) => Number(line.trim().split(" ")[0]));
  assert.equal(lengths.length, 10);
  assert.deepEqual(lengths, [...lengths].sort((a, b) => b - a));
  assert.equal(lengths[0], 202);
  assert.match(result.stderr, /^12 path\(s\)/m);
});

test("long paths outside resources/local-stack are ignored by the guard", () => {
  const root = tempRoot("edge-");
  fs.mkdirSync(path.join(root, "resources", "local-stack"), { recursive: true });
  for (const prefix of ["resources/other/", "locales/"]) {
    const file = path.join(root, ...pathOfLength(prefix, 200).split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "x");
  }
  const result = runSize(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /exceed/);
});

test("an empty win-unpacked (resources/ only, no local-stack) does not crash", () => {
  const root = tempRoot("edge-");
  fs.mkdirSync(path.join(root, "resources"));
  const result = runSize(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Electron runtime \(everything else\)/);
  assert.match(result.stdout, /Total\s+0 MiB \(budget 780\)/);
  assert.doesNotMatch(result.stdout, /Electron framework/);
});

// --- check-app-size: Mac layout and budgets --------------------------------

function macTree() {
  const root = tempRoot("edge-mac-");
  const contents = path.join(root, "Contents");
  writeSized(path.join(contents, "Frameworks", "Electron Framework"), 2 * MiB);
  writeSized(path.join(contents, "Resources", "local-stack", "app", "backend", "server.js"), 3 * MiB);
  writeSized(path.join(contents, "Resources", "local-stack", "app", "frontend", "page.js"), 4 * MiB);
  writeSized(path.join(contents, "MacOS", "Pandian"), 1 * MiB);
  return root;
}

const rowMiB = (stdout, name) => {
  const line = stdout.split("\n").find((l) => l.trimStart().startsWith(name));
  assert.ok(line, `row ${name} missing:\n${stdout}`);
  return Number(line.slice(2 + 40).trim().split(" ")[0]);
};

test("the Mac .app layout still reports and sums each part", () => {
  const root = macTree();
  const result = runSize(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(rowMiB(result.stdout, "Electron framework"), 2);
  assert.equal(rowMiB(result.stdout, "Backend"), 3);
  assert.equal(rowMiB(result.stdout, "Frontend"), 4);
  assert.equal(rowMiB(result.stdout, "Everything else"), 1);
  assert.equal(rowMiB(result.stdout, "Total"), 10);
  assert.doesNotMatch(result.stdout, /Electron runtime/);
});

test("the Mac layout does not apply the Windows path guard", () => {
  const root = macTree();
  const file = path.join(root, "Contents", ...pathOfLength("Resources/local-stack/app/backend/", 200).split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "x");
  const result = runSize(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /exceed/);
});

// Disk usage is block-based, so the boundary is tested a few blocks either
// side of 115 MiB (the margin covers any block size and the directory entries).
test("Windows backend budget: just under 115 MiB passes, just over fails", () => {
  const margin = 256 * 1024;
  for (const [bytes, status] of [[115 * MiB - margin, 0], [115 * MiB + margin, 1]]) {
    const root = tempRoot("edge-");
    writeSized(path.join(root, "resources", "local-stack", "app", "backend", "big.js"), bytes);
    const result = runSize(root);
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(result.status, status, `${bytes} bytes: ${result.stdout}${result.stderr}`);
    if (status === 1) assert.match(result.stderr, /Over budget: Backend\./);
  }
});

// --- package-desktop: the host's platform branch ---------------------------

function runPackage(args) {
  const dir = tempRoot("edge-npm-");
  const log = path.join(dir, "calls.jsonl");
  const fakeNpm = path.join(dir, "fake-npm.mjs");
  fs.writeFileSync(fakeNpm, [
    'import fs from "node:fs";',
    "fs.appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + \"\\n\");",
    "",
  ].join("\n"));
  const result = spawnSync(process.execPath, [packageScript, ...args], {
    encoding: "utf8",
    env: { ...process.env, npm_execpath: fakeNpm, FAKE_NPM_LOG: log },
  });
  const calls = fs.existsSync(log)
    ? fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    : [];
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr);
  return calls;
}

const isWinX64 = process.platform === "win32" && process.arch === "x64";
const localSkip = isWinX64 || ["darwin-arm64", "linux-x64"].includes(`${process.platform}-${process.arch}`)
  ? false
  : "only darwin-arm64, win32-x64 and linux-x64 take the local:* branch";

test("win32-x64 / darwin-arm64 / linux-x64 run local:fetch, local:build, local:stage, dist:local in order", { skip: localSkip }, () => {
  const calls = runPackage([]);
  assert.deepEqual(calls.map((c) => c.argv), [
    ["run", "local:fetch"],
    ["run", "local:build"],
    ["run", "local:stage"],
    ["run", "dist:local"],
  ]);
  for (const call of calls) assert.equal(path.resolve(call.cwd), path.resolve(desktop));
});

test("builder options are passed only to the last script", { skip: localSkip }, () => {
  const calls = runPackage(["--x64", "--publish", "never"]);
  assert.deepEqual(calls.map((c) => c.argv), [
    ["run", "local:fetch"],
    ["run", "local:build"],
    ["run", "local:stage"],
    ["run", "dist:local", "--", "--x64", "--publish", "never"],
  ]);
});

test("--signed picks dist:local:signed and is not forwarded to electron-builder", { skip: localSkip }, () => {
  const calls = runPackage(["--x64", "--signed"]);
  assert.deepEqual(calls.map((c) => c.argv), [
    ["run", "local:fetch"],
    ["run", "local:build"],
    ["run", "local:stage"],
    ["run", "dist:local:signed", "--", "--x64"],
  ]);
  assert.deepEqual(runPackage(["--signed"]).at(-1).argv, ["run", "dist:local:signed"]);
});

test("other platforms build the portable shell", { skip: localSkip ? false : "host takes the local:* branch" }, () => {
  assert.deepEqual(runPackage([]).map((c) => c.argv), [["run", "dist:shell"]]);
  assert.deepEqual(runPackage(["--signed"]).map((c) => c.argv), [["run", "dist:shell:signed"]]);
});

// --- electron-builder.local.json and package.json --------------------------

const localConfig = JSON.parse(fs.readFileSync(path.join(desktop, "electron-builder.local.json"), "utf8"));

test("electron-builder.local.json builds an NSIS installer for Windows", () => {
  assert.deepEqual(localConfig.win, { target: "nsis", icon: "assets/icon-1024.png" });
  assert.deepEqual(localConfig.nsis, { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false });
  assert.ok(fs.existsSync(path.join(desktop, localConfig.win.icon)), "Windows icon exists");
});

test("the local stack is a top-level extraResource, so Windows ships it like Mac", () => {
  assert.deepEqual(localConfig.extraResources, [{ from: "local-stack", to: "local-stack", filter: ["**/*"] }]);
  assert.equal(localConfig.win.extraResources, undefined);
  assert.equal(localConfig.mac.extraResources, undefined);
  assert.deepEqual(localConfig.files, ["src/**/*", "!src/**/*.test.*", "package.json"]);
});

// The config as it was at 9ffc79ec, before the Windows and Linux blocks were added.
const BASELINE = {
  appId: "com.vjk7989.pandian",
  productName: "Pandian",
  directories: { output: "dist" },
  files: ["src/**/*", "!src/**/*.test.*", "package.json"],
  extraResources: [{ from: "local-stack", to: "local-stack", filter: ["**/*"] }],
  mac: {
    category: "public.app-category.productivity",
    target: ["dir"],
    identity: "-",
    icon: "assets/icon-1024.png",
  },
};

test("the mac block and shared keys equal the 9ffc79ec baseline plus only win, nsis and linux", () => {
  assert.deepEqual(localConfig.mac, BASELINE.mac);
  const { win, nsis, linux, ...rest } = localConfig;
  assert.ok(win && nsis && linux);
  assert.deepEqual(rest, BASELINE);
});

test("electron-builder.local.json builds deb and AppImage for Linux", () => {
  assert.deepEqual(localConfig.linux, {
    target: ["deb", "AppImage"],
    executableName: "pandian",
    category: "Office",
    icon: "assets/icon-1024.png",
  });
  assert.ok(fs.existsSync(path.join(desktop, localConfig.linux.icon)), "Linux icon exists");
  assert.equal(localConfig.linux.extraResources, undefined);
});

test("package.json carries the deb maintainer and homepage", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8"));
  assert.equal(pkg.author, "Pandian <noreply@users.noreply.github.com>");
  assert.equal(pkg.homepage, "https://github.com/vjk7989/pandian");
});

test("packagedAppBinary on linux is dist/linux-unpacked/pandian", async () => {
  const { packagedAppBinary } = await import(pathToFileURL(path.join(desktop, "e2e", "helpers.mjs")).href);
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "linux" });
  try {
    assert.equal(packagedAppBinary("/d"), path.join("/d", "dist", "linux-unpacked", "pandian"));
  } finally {
    Object.defineProperty(process, "platform", real);
  }
});

// --- check-app-size: Linux layout ------------------------------------------

function linuxTree(longPath) {
  const root = tempRoot("edge-linux-");
  writeSized(path.join(root, "pandian"), 1 * MiB);
  writeSized(path.join(root, "resources", "local-stack", "app", "backend", "server.js"), 3 * MiB);
  writeSized(path.join(root, "resources", "local-stack", "app", "frontend", "page.js"), 4 * MiB);
  if (longPath) {
    const file = path.join(root, ...pathOfLength(STACK, 250).split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "x");
  }
  return root;
}

test("the linux-unpacked layout reports each part and does not apply the Windows path guard", () => {
  const root = linuxTree(true);
  const result = runSize(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(rowMiB(result.stdout, "Backend"), 3);
  assert.equal(rowMiB(result.stdout, "Frontend"), 4);
  assert.equal(rowMiB(result.stdout, "Electron runtime (everything else)"), 1);
  assert.equal(rowMiB(result.stdout, "Total"), 8);
  assert.doesNotMatch(result.stderr, /exceed/);
});

test("dist:local targets the host OS; the signed scripts still force --mac", () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8"));
  assert.doesNotMatch(scripts["dist:local"], /--mac\b/);
  assert.match(scripts["dist:local"], /--config electron-builder\.local\.json/);
  assert.match(scripts["dist:local:signed"], /electron-builder --mac --config electron-builder\.release\.local\.json/);
  assert.match(scripts["dist:shell:signed"], /electron-builder --mac --config electron-builder\.release\.json/);
});
