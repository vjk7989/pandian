import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hostAllowed, hostnameOf } from "./hostAllow";

// The add-in's production server is plain JS with no build step, so it carries
// a copy of the logic; it must decide every case exactly as the shared code does.
const TABLE: [string | undefined, Record<string, string>][] = [
    ["localhost", {}], ["LOCALHOST", {}], ["localhost.", {}], ["127.0.0.1:3200", {}], ["[::1]:3200", {}], ["::1", {}],
    ["evil.example", {}], ["localhost.evil.example", {}], ["127.0.0.1.nip.io", {}], ["::ffff:127.0.0.1", {}],
    ["user@localhost", {}], ["", {}], [undefined, {}],
    ["backend:3001", { PANDIAN_ALLOWED_HOSTS: " backend , http://pandian.lan:8443/ " }],
    ["pandian.lan", { PANDIAN_ALLOWED_HOSTS: " backend , http://pandian.lan:8443/ " }],
    ["evil.example", { PANDIAN_ALLOWED_HOSTS: "backend" }],
    ["evil.example", { PANDIAN_SINGLE_USER: "0" }], ["evil.example", { PANDIAN_SINGLE_USER: "" }], ["", { PANDIAN_SINGLE_USER: "0" }],
];

describe("host allow-list", () => {
    it("is decided identically by the Word add-in server's copy", async () => {
        // Evaluate only the marked guard block: importing server.mjs itself
        // would need a file: import.meta.url the test runner does not give it.
        const source = readFileSync(path.resolve(__dirname, "../../../word-addin/server.mjs"), "utf8");
        const block = source.slice(source.indexOf("// <host-guard>"), source.indexOf("// </host-guard>")).replace(/^export /gm, "");
        const addin = new Function(`${block}
return { hostAllowed };`)() as {
            hostAllowed: (host: string | undefined, env: Record<string, string>) => boolean;
        };
        for (const [host, env] of TABLE) {
            expect(addin.hostAllowed(host, env), `${String(host)} ${JSON.stringify(env)}`).toBe(hostAllowed(host, env));
        }
    });

    it("is identical in the backend and @pandian/client", () => {
        expect(readFileSync(path.resolve(__dirname, "hostAllow.ts"), "utf8"))
            .toBe(readFileSync(path.resolve(__dirname, "../../../backend/src/lib/hostAllow.ts"), "utf8"));
    });

    it.each([
        ["localhost", true], ["LOCALHOST", true], ["localhost.", true], ["127.0.0.1:3001", true],
        ["[::1]:3001", true], ["::1", true], ["evil.example", false], ["localhost.evil.example", false],
        ["127.0.0.1.nip.io", false], ["::ffff:127.0.0.1", false], ["", false], [undefined, false],
    ])("decides %j -> %s in single-user mode", (host, expected) => {
        expect(hostAllowed(host, {})).toBe(expected);
    });

    it("lists names, URL-form entries too, and is off in multi-user mode", () => {
        const env = { PANDIAN_ALLOWED_HOSTS: " backend , http://pandian.lan:8443/ " };
        expect(hostAllowed("backend:3001", env)).toBe(true);
        expect(hostAllowed("pandian.lan", env)).toBe(true);
        expect(hostAllowed("evil.example", env)).toBe(false);
        expect(hostAllowed("evil.example", { PANDIAN_SINGLE_USER: "0" })).toBe(true);
        expect(hostnameOf("[::1]:80")).toBe("::1");
    });
});
