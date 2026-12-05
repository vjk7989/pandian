// Tabular, title, memory-curator and subagent models run tools, so a local
// CLI model (text only) is not an accepted setting for them.
import { describe, expect, it } from "vitest";

import { validateProfilePayload } from "../user.profile.validation";

describe("validateProfilePayload with a cli/* model", () => {
    it.each(["tabularModel", "titleModel", "memoryCuratorModel", "subagentModel"])(
        "rejects it for %s like any unsupported model",
        (field) => {
            expect(validateProfilePayload({ [field]: "cli/codex" })).toEqual({
                ok: false,
                detail: `Unsupported ${field}`,
            });
        },
    );

    it("still accepts an API model and a cleared setting", () => {
        expect(validateProfilePayload({ tabularModel: "claude-sonnet-5-5" })).toMatchObject({
            ok: true,
        });
        expect(validateProfilePayload({ titleModel: null })).toMatchObject({ ok: true });
    });
});
