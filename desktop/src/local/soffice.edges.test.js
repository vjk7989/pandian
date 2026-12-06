const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { findSoffice } = require("./supervisor");

// Edge cases for findSoffice and the local-mode platform gate. The happy paths
// live in supervisor.test.js.

const WIN_TAIL = ["LibreOffice", "program", "soffice.exe"];
const only = (target) => (p) => p === target;
const record = () => {
  const seen = [];
  return { seen, exists: (p) => (seen.push(p), false) };
};

// --- Windows environment-variable casing -----------------------------------
// Windows env names are case-insensitive. process.env itself honours that, but
// a plain-object copy ({ ...process.env }) keeps whatever spelling the parent
// process used. A parent started from Git Bash/MSYS passes `PROGRAMFILES` in
// upper case (observed on the dev machine), so such a copy has no
// `ProgramFiles` key at all.

test("win32: finds the 64-bit soffice when the env spells it PROGRAMFILES (copied env)", () => {
  const env = { PROGRAMFILES: "C:\\Program Files" };
  const expected = path.win32.join("C:\\Program Files", ...WIN_TAIL);
  // Expected behaviour; currently fails because sofficeCandidates reads
  // env.ProgramFiles case-sensitively. See the report.
  assert.equal(findSoffice("win32", env, only(expected)), expected);
});

test("win32: finds the x86 soffice when the env spells it ProgramFiles(X86) (copied env)", () => {
  const env = { "ProgramFiles(X86)": "C:\\Program Files (x86)" };
  const expected = path.win32.join("C:\\Program Files (x86)", ...WIN_TAIL);
  assert.equal(findSoffice("win32", env, only(expected)), expected);
});

test(
  "win32: the default env (real process.env) resolves ProgramFiles case-insensitively",
  { skip: process.platform !== "win32" && "real Windows env only" },
  () => {
    const expected = path.win32.join(process.env.ProgramFiles, ...WIN_TAIL);
    assert.equal(findSoffice("win32", undefined, only(expected)), expected);
  },
);

// --- Windows path construction ---------------------------------------------

test("win32: a trailing backslash on %ProgramFiles% does not double the separator", () => {
  const { seen, exists } = record();
  findSoffice("win32", { ProgramFiles: "C:\\Program Files\\" }, exists);
  assert.deepEqual(seen, ["C:\\Program Files\\LibreOffice\\program\\soffice.exe"]);
});

test("win32: spaces and parentheses in the Program Files dirs are kept verbatim, with backslashes on any host", () => {
  const { seen, exists } = record();
  findSoffice(
    "win32",
    { ProgramFiles: "D:\\My Programs", "ProgramFiles(x86)": "D:\\My Programs (x86)\\" },
    exists,
  );
  assert.deepEqual(seen, [
    "D:\\My Programs\\LibreOffice\\program\\soffice.exe",
    "D:\\My Programs (x86)\\LibreOffice\\program\\soffice.exe",
  ]);
  for (const p of seen) assert.ok(!p.includes("/"), `no POSIX separator in ${p}`);
});

test("win32: an empty %ProgramFiles% is skipped rather than producing a relative path", () => {
  const { seen, exists } = record();
  findSoffice("win32", { ProgramFiles: "", "ProgramFiles(x86)": "C:\\Program Files (x86)" }, exists);
  assert.deepEqual(seen, ["C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe"]);
});

// --- Precedence -------------------------------------------------------------

test("win32: when both Program Files dirs have soffice, the 64-bit one wins", () => {
  const env = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)" };
  const x64 = path.win32.join("C:\\Program Files", ...WIN_TAIL);
  assert.equal(findSoffice("win32", env, () => true), x64);
});

test("linux: candidates are checked in the listed order and the first hit wins", () => {
  const order = ["/usr/bin/soffice", "/usr/bin/libreoffice", "/usr/lib/libreoffice/program/soffice"];
  const { seen, exists } = record();
  assert.equal(findSoffice("linux", {}, exists), null);
  assert.deepEqual(seen, order);
  assert.equal(findSoffice("linux", {}, () => true), order[0]);
  assert.equal(findSoffice("linux", {}, (p) => p !== order[0]), order[1]);
});

test("linux and darwin ignore Windows Program Files variables", () => {
  const env = { ProgramFiles: "C:\\Program Files" };
  for (const platform of ["linux", "darwin"]) {
    const { seen, exists } = record();
    findSoffice(platform, env, exists);
    assert.ok(seen.every((p) => !p.includes("Program Files")), `${platform}: ${seen}`);
  }
});

// --- exists() failure -------------------------------------------------------
// fs.existsSync never throws, but the injected seam may. The implementation
// does not guard the callback, so an exception propagates to the caller
// (startLocalStack). Asserted as current behaviour.

test("an exists() that throws (EACCES) propagates out of findSoffice", () => {
  const eacces = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  const throwing = () => {
    throw eacces;
  };
  for (const platform of ["win32", "linux", "darwin"]) {
    assert.throws(
      () => findSoffice(platform, { ProgramFiles: "C:\\Program Files" }, throwing),
      (err) => err === eacces,
      platform,
    );
  }
});

test("the default exists (fs.existsSync) does not throw on an unreadable or odd path", () => {
  assert.doesNotThrow(() => findSoffice("win32", { ProgramFiles: "\0bad" }));
});

// --- STATIC GUARD: main.js localStackAvailable -------------------------------
// main.js has no seam (it requires electron at load time), so these tests read
// the source as text. They guard the platform gate against regressions; they
// do not execute it.

const desktopSrc = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(desktopSrc, rel), "utf8");

function functionBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} not found`);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open, i + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}

test("STATIC GUARD: localStackAvailable allows darwin/arm64, win32/x64 and linux/x64 only", () => {
  const body = functionBody(read("main.js"), "localStackAvailable");
  const gate = body.split("\n").find((l) => l.includes("supported ="));
  assert.ok(gate, "a `supported =` platform gate line");
  assert.match(gate, /isMac\s*&&\s*process\.arch\s*===\s*"arm64"/);
  assert.match(gate, /process\.platform\s*===\s*"win32"\s*&&\s*process\.arch\s*===\s*"x64"/);
  assert.match(gate, /process\.platform\s*===\s*"linux"\s*&&\s*process\.arch\s*===\s*"x64"/);
  assert.doesNotMatch(gate, /linux"[^)]*"arm64"/, "no linux/arm64");
  assert.doesNotMatch(gate, /"x64"[^)]*isMac|isMac[^)]*"x64"/, "no darwin/x64");
  assert.doesNotMatch(gate, /win32"[^)]*"arm64"/, "no win32/arm64");
  assert.match(body, /if \(!supported\) return false;/);
});

// --- STATIC GUARD: local-mode copy --------------------------------------------

test("STATIC GUARD: connect.html and local-boot.html say 'this computer', not 'this Mac'", () => {
  for (const page of ["pages/connect.html", "pages/local-boot.html"]) {
    const html = read(page);
    assert.doesNotMatch(html, /this Mac\b/i, page);
    assert.match(html, /this computer/, page);
  }
});

test("STATIC GUARD: file-access.html (macOS-only) may still say 'this Mac'", () => {
  // No assertion on presence: the page is allowed, not required, to mention it.
  assert.doesNotThrow(() => read("pages/file-access.html"));
});
