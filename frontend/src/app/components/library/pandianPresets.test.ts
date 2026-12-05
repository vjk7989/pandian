// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  addPresetTemplate,
  isPresetDocument,
  PRESET_TEMPLATES,
  presetDirectory,
} from "./presetTemplates";

vi.mock("@/app/lib/pandianApi", () => ({ uploadLibraryDocument: vi.fn() }));

const root = path.resolve(__dirname, "../../../../public/preset-templates");
const pandianRoot = path.join(root, "Pandian");

// The bytes git commits: a Windows checkout with core.autocrlf=true holds
// CRLF in the working tree but LF in the repository, and the manifest
// describes the committed (LF) bytes.
function committedBytes(id: string) {
  const text = readFileSync(path.join(root, id)).toString("utf8");
  return Buffer.from(text.replace(/\r\n/g, "\n"), "utf8");
}
const text = (id: string) => committedBytes(id).toString("utf8");

const SLUGS = {
  "legal-notice": [/LEGAL NOTICE/],
  vakalatnama: [/VAKALATNAMA/],
  affidavit: [/AFFIDAVIT/, /VERIFICATION/, /verif(y|ied)/i],
  "writ-petition-art-226": [/Article 226/i, /Constitution of India/i],
  "slp-synopsis-list-of-dates": [
    /Article 136/i,
    /SYNOPSIS/,
    /LIST OF DATES/,
  ],
  "bail-application-bnss-483": [
    /Section 483/i,
    /Bharatiya Nagarik Suraksha Sanhita/i,
  ],
} as const;
const EXPECTED_IDS = Object.keys(SLUGS)
  .map((slug) => `Pandian/${slug}/${slug}.md`)
  .sort();
const pandian = () =>
  PRESET_TEMPLATES.filter((preset) => preset.publisher === "Pandian");

describe("Pandian preset templates", () => {
  it("catalogs exactly the six Indian drafting templates on disk", () => {
    const files = readdirSync(pandianRoot, {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
      .map((entry) =>
        path
          .relative(root, path.join(entry.parentPath, entry.name))
          .split(path.sep)
          .join("/"),
      )
      .sort();
    expect(files).toEqual(EXPECTED_IDS);
    expect(pandian().map((preset) => preset.id).sort()).toEqual(EXPECTED_IDS);
    // No Pandian file is filed under another publisher, nor the reverse.
    for (const preset of PRESET_TEMPLATES) {
      expect(preset.id.startsWith("Pandian/")).toBe(
        preset.publisher === "Pandian",
      );
    }
  });

  it.each(EXPECTED_IDS)(
    "%s matches its manifest size and sha256 as committed",
    (id) => {
      const preset = PRESET_TEMPLATES.find((item) => item.id === id)!;
      const bytes = committedBytes(id);
      expect(bytes.includes(0x0d)).toBe(false);
      expect(bytes.length).toBe(preset.size);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(
        preset.sha256,
      );
    },
  );

  it.each(EXPECTED_IDS)("%s is credited to Pandian under MIT", (id) => {
    const preset = PRESET_TEMPLATES.find((item) => item.id === id)!;
    const slug = id.split("/")[1];
    expect(preset).toMatchObject({
      publisher: "Pandian",
      license: "MIT",
      licenseUrl: "https://opensource.org/license/mit",
      format: "md",
      group: `Pandian/${slug}`,
      filename: `${slug}.md`,
    });
    expect(preset.sourceUrl).toMatch(/^https:\/\//);
    expect(preset.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(preset.size).toBeGreaterThan(0);
  });

  it("agrees with the publisher entry the build script would regenerate", () => {
    const script = readFileSync(
      path.resolve(__dirname, "../../../../../scripts/build-preset-templates.mjs"),
      "utf8",
    );
    const block = script.match(/Pandian:\s*\{([^}]*)\}/)?.[1];
    expect(block).toBeDefined();
    const field = (name: string) =>
      block!.match(new RegExp(`${name}:\\s*"([^"]*)"`))?.[1];
    for (const preset of pandian()) {
      expect(preset.sourceUrl).toBe(field("sourceUrl"));
      expect(preset.license).toBe(field("license"));
      expect(preset.licenseUrl).toBe(field("licenseUrl"));
    }
  });

  it.each(Object.entries(SLUGS))(
    "%s drafts the required instrument",
    (slug, patterns) => {
      const body = text(`Pandian/${slug}/${slug}.md`);
      for (const pattern of patterns) expect(body).toMatch(pattern);
    },
  );

  it.each(EXPECTED_IDS)(
    "%s uses DD/MM/YYYY date placeholders and Indian legal English",
    (id) => {
      const body = text(id);
      expect(body).toContain("[DD/MM/YYYY]");
      // No other date convention.
      expect(body).not.toMatch(/MM\/DD\/YYYY|YYYY-MM-DD|Month DD,? YYYY/i);
      expect(body).not.toMatch(/\[(MM|Month)\b/);
      // No US-specific usage.
      expect(body).not.toMatch(/\bEsq\b\.?/);
      expect(body).not.toMatch(/\bCounty\b/i);
      expect(body).not.toMatch(/Plaintiff'?s attorney|attorney[- ]at[- ]law/i);
      expect(body).not.toMatch(/\battorney\b/i);
      expect(body).not.toMatch(/\$|\bUSD\b|\bdollars?\b/i);
      expect(body).not.toMatch(/\bzip code\b|\bSuperior Court\b|\bDistrict of Columbia\b/i);
      expect(body).not.toMatch(/\bnotarized\b|\bcounselor\b|\bfavor\b/i);
    },
  );

  it("files the templates under a Pandian folder with one folder per slug", () => {
    const { documents, folders } = presetDirectory();
    const top = folders.find(
      (folder) => folder.name === "Pandian" && folder.parent_folder_id === null,
    );
    expect(top).toBeDefined();
    const slugFolders = folders.filter(
      (folder) => folder.parent_folder_id === top!.id,
    );
    expect(slugFolders.map((folder) => folder.name).sort()).toEqual(
      Object.keys(SLUGS).sort(),
    );
    for (const id of EXPECTED_IDS) {
      const document = documents.find((item) => item.id === id)!;
      const folder = folders.find((item) => item.id === document.folder_id);
      expect(folder?.name).toBe(id.split("/")[1]);
    }
  });

  it("keeps every Pandian reference download-only", async () => {
    for (const preset of pandian()) {
      expect(isPresetDocument(preset)).toBe(false);
      await expect(
        addPresetTemplate(preset, "folder-1", new AbortController().signal),
      ).rejects.toThrow("download only");
    }
  });
});
