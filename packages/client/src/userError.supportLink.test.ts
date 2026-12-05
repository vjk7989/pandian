import { describe, expect, it } from "vitest";
import {
    SUPPORT_PUBLIC_NOTICE,
    SUPPORT_URL,
    buildSupportIssueUrl,
    describeError,
    type UserFacingError,
} from "./userError";

// The pre-filled GitHub issue link (B1, ADR-17). The tracker is PUBLIC, so
// whatever the link pre-fills is one click away from being published: only
// non-sensitive technical details may be in it.

type LinkError = Pick<UserFacingError, "kind" | "status" | "code" | "requestId">;

const BASE: LinkError = {
    kind: "server",
    status: 500,
    code: "internal_error",
    requestId: "req-42",
};

const WHEN = new Date("2026-12-06T10:00:00Z");

function parts(href: string) {
    const url = new URL(href);
    return {
        url,
        title: url.searchParams.get("title") ?? "",
        body: url.searchParams.get("body") ?? "",
    };
}

describe("support issue link: shape", () => {
    it("opens the new-issue form of the one SUPPORT_URL over https", () => {
        const { url } = parts(buildSupportIssueUrl(BASE, { when: WHEN }));
        expect(url.protocol).toBe("https:");
        expect(url.origin + url.pathname).toBe(`${SUPPORT_URL}/new`);
        expect([...url.searchParams.keys()].sort()).toEqual(["body", "title"]);
    });

    it("titles the issue with a fixed prefix, the kind and the code only", () => {
        expect(parts(buildSupportIssueUrl(BASE, { when: WHEN })).title).toBe(
            "Pandian support: server (internal_error)",
        );
        expect(
            parts(buildSupportIssueUrl({ ...BASE, code: null }, { when: WHEN })).title,
        ).toBe("Pandian support: server");
    });

    it("starts the body with the public notice, then lists the technical details", () => {
        const { body } = parts(
            buildSupportIssueUrl(BASE, {
                when: WHEN,
                product: "web",
                version: "2.1.0+abc1234",
            }),
        );
        expect(body).toBe(
            [
                "This issue is public. Don't include client names, case details or other confidential information.",
                "",
                "--- Technical details ---",
                "Request ID: req-42",
                "Error code: internal_error",
                "HTTP status: 500",
                "Category: server",
                "Version: 2.1.0+abc1234",
                "Client: web",
                "Time: 2026-12-06T10:00:00.000Z",
            ].join("\n"),
        );
        expect(body.startsWith(SUPPORT_PUBLIC_NOTICE)).toBe(true);
    });

    it("omits unknown fields and never writes null or undefined", () => {
        const { body } = parts(
            buildSupportIssueUrl(
                { kind: "network", status: null, code: null, requestId: null },
                { when: WHEN },
            ),
        );
        expect(body).not.toMatch(/\bnull\b|\bundefined\b/);
        expect(body).not.toContain("Request ID");
        expect(body).not.toContain("HTTP status");
        expect(body).not.toContain("Error code");
    });

    it("encodes spaces as %20, not '+'", () => {
        const href = buildSupportIssueUrl(BASE, { when: WHEN });
        expect(href).toContain("title=Pandian%20support%3A%20server");
        expect(href).not.toContain("+");
    });
});

describe("support issue link: privacy", () => {
    const forbidden = () =>
        Object.assign(
            new Error("dave@firm.test does not have access to 'Acme merger'"),
            { status: 403, code: "forbidden", requestId: "req-403" },
        );

    it("(precondition) a 403 offers support and shows its detail verbatim", () => {
        const described = describeError(forbidden());
        expect(described.kind).toBe("forbidden");
        expect(described.supportable).toBe(true);
        expect(described.message).toContain("dave@firm.test");
    });

    it("never puts a 4xx detail, its title or its message in the public issue", () => {
        const decoded = decodeURIComponent(
            buildSupportIssueUrl(describeError(forbidden()), { when: WHEN }),
        );
        expect(decoded).not.toMatch(/dave@firm\.test|Acme merger/);
        expect(decoded).toContain("Request ID: req-403");
    });

    it("never carries a raw error message, token, email, stack or 5xx body", () => {
        const raw = Object.assign(
            new Error(
                'Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig for alice@firm.test: relation "documents" failed',
            ),
            { status: 500 },
        );
        raw.stack = "Error: boom\n    at saveDocument (/srv/app/src/documents.ts:42:7)";
        const decoded = decodeURIComponent(
            buildSupportIssueUrl(describeError(raw), { when: WHEN }),
        );
        expect(decoded).not.toMatch(/eyJ|secret|Bearer|alice@firm\.test|relation/);
        expect(decoded).not.toMatch(/documents\.ts|\bat saveDocument\b/);
    });

    it("has no page, URL or user agent to carry", () => {
        const decoded = decodeURIComponent(
            buildSupportIssueUrl(BASE, { when: WHEN, product: "web" }),
        );
        expect(decoded).not.toMatch(/Page:|Browser:/);
        expect(decoded.replace(SUPPORT_URL, "")).not.toMatch(/https?:\/\//);
    });
});

describe("support issue link: length", () => {
    it("is far under the cap for an ordinary failure", () => {
        expect(buildSupportIssueUrl(BASE, { when: WHEN }).length).toBeLessThan(1000);
    });

    it("never exceeds 4000 characters, however long a field is", () => {
        const href = buildSupportIssueUrl(
            { ...BASE, requestId: "r".repeat(20_000), code: "c".repeat(5_000) },
            { when: WHEN, version: "v".repeat(20_000) },
        );
        expect(href.length).toBeLessThanOrEqual(4000);
        expect(() => new URL(href)).not.toThrow();
    });

    it("never cuts an astral character in half when shortening", () => {
        const href = buildSupportIssueUrl(
            { ...BASE, requestId: "\u{1F4C4}".repeat(8_000) },
            { when: WHEN },
        );
        expect(href.length).toBeLessThanOrEqual(4000);
        const body = new URL(href).searchParams.get("body") ?? "";
        expect(body).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    });
});
