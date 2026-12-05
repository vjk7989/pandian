import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The retired bulk-data wire fields must not return to the contract or the
// consumers that read them.
const repo = resolve(__dirname, "../../../..");
const read = (file: string) => readFileSync(resolve(repo, file), "utf8");

describe("Indian Kanoon wire fields", () => {
    it.each([
        "packages/contracts/index.d.ts",
        "frontend/src/app/lib/pandianApi.ts",
        "frontend/src/app/contexts/UserProfileContext.tsx",
        "frontend/src/app/components/settings/IndianKanoonConnector.tsx",
        "frontend/src/app/(pages)/settings/connectors/page.tsx",
    ])("%s has no bulk-data field", (file) => {
        expect(read(file)).not.toMatch(/bulkData|indianKanoonBulkData/);
    });
});
