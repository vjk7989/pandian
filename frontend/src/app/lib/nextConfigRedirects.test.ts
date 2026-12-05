import { expect, it } from "vitest";
import nextConfig from "../../../next.config";

const REMOVED = [
    "/login",
    "/signup",
    "/setup",
    "/forgot-password",
    "/reset-password",
    "/verify-mfa",
    "/auth/callback",
    "/settings/security",
];

it("sends every removed sign-in path and its sub-paths to / without a permanent redirect", async () => {
    const redirects = await nextConfig.redirects!();
    for (const route of REMOVED) {
        for (const source of [route, `${route}/:path*{/}?`]) {
            expect(redirects, source).toContainEqual({
                source,
                destination: "/",
                permanent: false,
            });
        }
    }
});
