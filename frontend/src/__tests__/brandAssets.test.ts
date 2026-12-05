// @vitest-environment node
// The Pandian brand assets: the web icon and favicon, the link preview image,
// the Word add-in icons and the desktop dock icon. Image headers are parsed by
// hand so the check needs no image library.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(__dirname, "../../..");
const read = (relative: string) => readFileSync(path.join(repoRoot, relative));

const NAVY = "#1F2A5A";
const SAFFRON = "#F28C28";

function pngSize(bytes: Buffer) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!signature.every((value, index) => bytes[index] === value)) return null;
  if (bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpegSize(bytes: Buffer) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1];
    // Fill bytes and standalone markers carry no length.
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    const isFrame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isFrame) {
      return {
        height: bytes.readUInt16BE(offset + 5),
        width: bytes.readUInt16BE(offset + 7),
      };
    }
    offset += 2 + length;
  }
  return null;
}

function icoEntries(bytes: Buffer) {
  expect(bytes.readUInt16LE(0)).toBe(0);
  expect(bytes.readUInt16LE(2)).toBe(1);
  const count = bytes.readUInt16LE(4);
  return Array.from({ length: count }, (_, index) => {
    const entry = 6 + index * 16;
    return {
      width: bytes[entry] || 256,
      height: bytes[entry + 1] || 256,
      size: bytes.readUInt32LE(entry + 8),
      offset: bytes.readUInt32LE(entry + 12),
    };
  });
}

describe("web icon (icon.svg)", () => {
  const svg = read("frontend/src/app/icon.svg").toString("utf8");

  it("has a square viewBox", () => {
    const viewBox = svg.match(/viewBox="([^"]+)"/)?.[1];
    expect(viewBox).toBeDefined();
    const [, , width, height] = viewBox!.trim().split(/[\s,]+/).map(Number);
    expect(width).toBeGreaterThan(0);
    expect(width).toBe(height);
    // An explicit width/height, if present, keeps the same square.
    const w = svg.match(/<svg[^>]*\swidth="([\d.]+)"/)?.[1];
    const h = svg.match(/<svg[^>]*\sheight="([\d.]+)"/)?.[1];
    expect(w).toBe(h);
  });

  it("carries no script, event handler or external reference", () => {
    expect(svg).not.toMatch(/<script/i);
    expect(svg).not.toMatch(/\son[a-z]+\s*=/i);
    expect(svg).not.toMatch(/<image\b/i);
    expect(svg).not.toMatch(/<foreignObject/i);
    expect(svg).not.toMatch(/@import/i);
    expect(svg).not.toMatch(/url\(\s*['"]?(https?:|\/\/|data:)/i);
    // Only the SVG namespace declaration may name an http(s) URL.
    const urls = svg.match(/(?:https?:)?\/\/[^\s"')]+/gi) ?? [];
    expect(urls).toEqual(["http://www.w3.org/2000/svg"]);
    expect(svg).not.toMatch(/(?:xlink:)?href\s*=\s*["'](?!#)/i);
  });

  it("is smaller than 6 KB", () => {
    expect(read("frontend/src/app/icon.svg").length).toBeLessThan(6 * 1024);
  });

  it("uses the navy and saffron brand colours", () => {
    expect(svg.toUpperCase()).toContain(NAVY);
    expect(svg.toUpperCase()).toContain(SAFFRON);
  });
});

describe("favicon.ico", () => {
  it("is a multi-size ICO holding 16, 32 and 48 pixel images", () => {
    const relative = "frontend/src/app/favicon.ico";
    expect(existsSync(path.join(repoRoot, relative))).toBe(true);
    const bytes = read(relative);
    const entries = icoEntries(bytes);
    expect(entries.length).toBeGreaterThanOrEqual(3);
    const sizes = entries.map((entry) => entry.width);
    for (const size of [16, 32, 48]) expect(sizes).toContain(size);
    for (const entry of entries) {
      expect(entry.width).toBe(entry.height);
      // Every image lies inside the file, after the directory.
      expect(entry.offset).toBeGreaterThanOrEqual(6 + entries.length * 16);
      expect(entry.offset + entry.size).toBeLessThanOrEqual(bytes.length);
      const image = bytes.subarray(entry.offset, entry.offset + entry.size);
      const png = pngSize(image);
      if (png) {
        // An embedded PNG agrees with its directory entry.
        expect(png).toEqual({ width: entry.width, height: entry.height });
      } else {
        // Otherwise a BITMAPINFOHEADER (40 bytes) with the same width.
        expect(image.readUInt32LE(0)).toBe(40);
        expect(image.readInt32LE(4)).toBe(entry.width);
      }
    }
  });
});

describe("raster brand assets", () => {
  it.each([
    ["frontend/public/link-image.jpg", 1200, 630],
    ["docs/assets/link-image.jpg", 1200, 630],
  ])("%s is a %ix%i JPEG", (relative, width, height) => {
    expect(jpegSize(read(relative))).toEqual({ width, height });
  });

  it.each([
    ["word-addin/assets/icon-16.png", 16],
    ["word-addin/assets/icon-32.png", 32],
    ["word-addin/assets/icon-80.png", 80],
    ["desktop/assets/icon-1024.png", 1024],
  ])("%s is a %i pixel square PNG", (relative, size) => {
    expect(pngSize(read(relative))).toEqual({ width: size, height: size });
  });

  it("rejects a file that is not the expected image type", () => {
    expect(pngSize(read("frontend/public/link-image.jpg"))).toBeNull();
    expect(jpegSize(read("desktop/assets/icon-1024.png"))).toBeNull();
    expect(pngSize(Buffer.alloc(0))).toBeNull();
    expect(jpegSize(Buffer.alloc(0))).toBeNull();
  });
});

describe("desktop mac icon", () => {
  const icns = ["icon", "icns"].join(".");
  const makeIcns = ["make", "icns.sh"].join("-");

  it("no longer ships a hand-built .icns or its script", () => {
    expect(existsSync(path.join(repoRoot, "desktop/assets", icns))).toBe(false);
    expect(existsSync(path.join(repoRoot, "desktop/scripts", makeIcns))).toBe(
      false,
    );
  });

  it.each([
    "desktop/electron-builder.json",
    "desktop/electron-builder.local.json",
    "desktop/electron-builder.release.json",
  ])("%s points every icon at an existing file", (relative) => {
    const config = JSON.parse(read(relative).toString("utf8"));
    expect(config.mac?.icon).toEqual(expect.any(String));
    const icons = [config.icon, config.mac?.icon].filter(
      (icon): icon is string => typeof icon === "string",
    );
    for (const icon of icons) {
      expect(
        existsSync(path.join(repoRoot, "desktop", icon)),
        `${relative}: ${icon}`,
      ).toBe(true);
    }
  });

  it("is referenced by no tracked file", () => {
    expect(
      execFileSync("git", ["ls-files", ".github/workflows/desktop.yml"], {
        cwd: repoRoot,
        encoding: "utf8",
      }).trim(),
    ).toBe(".github/workflows/desktop.yml");
    // git grep scans the working copy of every tracked file (workflows,
    // desktop scripts, docs); status 1 means no match.
    const result = spawnSync(
      "git",
      ["grep", "-l", "-I", "-F", "-e", icns, "-e", makeIcns],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(result.error).toBeUndefined();
    expect(result.stdout.split(/\r?\n/).filter(Boolean)).toEqual([]);
    expect(result.status).toBe(1);
  });
});
