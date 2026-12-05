// @vitest-environment node
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PandianIcon } from "./PandianIconUI";

// Next renders the header, sidebar and onboarding logos on the server, where
// there is no document or MutationObserver. The mark must render there with
// the light brand palette and never touch the DOM during render.
describe("PandianIcon on the server", () => {
    it("has no document in this environment", () => {
        expect(typeof document).toBe("undefined");
        expect(typeof MutationObserver).toBe("undefined");
    });

    it("renders the light brand mark without touching document", () => {
        const html = renderToString(<PandianIcon size={22} />);
        expect(html).toContain('viewBox="0 0 512 512"');
        expect(html).toContain('width="22"');
        expect(html).toContain('stroke="#1F2A5A"');
        expect(html).toContain('stroke="#F28C28"');
        expect(html).toContain('aria-hidden="true"');
        expect(html).not.toContain("#E2E8F0");
        expect(html.match(/data-part="spoke"/g)).toHaveLength(24);
    });

    it("renders a labelled mark as a named img", () => {
        const html = renderToString(<PandianIcon label={`Pandian & "Co"`} />);
        expect(html).toContain('role="img"');
        expect(html).toContain('aria-label="Pandian &amp; &quot;Co&quot;"');
        expect(html).not.toContain("aria-hidden");
    });

    it("renders status palettes on the server", () => {
        expect(renderToString(<PandianIcon error done />)).toContain('stroke="#DC2626"');
        expect(renderToString(<PandianIcon done tint="sky" />)).toContain('stroke="#16A34A"');
    });
});
