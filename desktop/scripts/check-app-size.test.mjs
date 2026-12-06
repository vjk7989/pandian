import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const script = path.join(import.meta.dirname, "check-app-size.mjs");

function winUnpacked(longName) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "size-"));
  const stack = path.join(root, "resources", "local-stack");
  fs.mkdirSync(path.join(stack, "bin"), { recursive: true });
  fs.mkdirSync(path.join(stack, "app", "backend"), { recursive: true });
  fs.mkdirSync(path.join(stack, "app", "frontend"), { recursive: true });
  fs.writeFileSync(path.join(root, "Pandian.exe"), "x");
  if (longName) {
    const deep = path.join(stack, "app", "backend", ...Array(5).fill("d".repeat(40)));
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, "f.js"), "x");
  }
  return root;
}

const run = (root) => spawnSync(process.execPath, [script, root], { encoding: "utf8" });

test("accepts a win-unpacked layout within budget", () => {
  const root = winUnpacked(false);
  const result = run(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Electron runtime/);
});

test("fails and lists local-stack paths over 180 characters", () => {
  const root = winUnpacked(true);
  const result = run(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /exceed 180 characters/);
  assert.match(result.stderr, /resources\/local-stack\/app\/backend\/d{40}/);
});

test("rejects a directory that is not a packaged app", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "size-"));
  const result = run(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /No packaged app/);
});

test("counts two distinct files separately", () => {
  const root = winUnpacked(false);
  const backend = path.join(root, "resources", "local-stack", "app", "backend");
  fs.writeFileSync(path.join(backend, "a.bin"), Buffer.alloc(2 * 1024 * 1024, 1));
  fs.writeFileSync(path.join(backend, "b.bin"), Buffer.alloc(2 * 1024 * 1024, 2));
  const result = run(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Total[ ]+4 MiB/);
});
