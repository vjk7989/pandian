/**
 * The public base URL of this deployment, for metadata that must be absolute
 * (OpenGraph and Twitter images). It is FRONTEND_URL, the setting the rest of
 * the stack already uses, and falls back to the local default.
 */
export const DEFAULT_SITE_URL = "http://localhost:3000";

export function siteUrl(env: Record<string, string | undefined> = process.env): URL {
    const configured = env.FRONTEND_URL?.trim();
    if (configured) {
        try {
            const url = new URL(configured);
            // Credentials in a base URL would be published in page metadata.
            const plain = !url.username && !url.password;
            if ((url.protocol === "http:" || url.protocol === "https:") && plain) return url;
        } catch {
            // Fall through to the default.
        }
    }
    return new URL(DEFAULT_SITE_URL);
}
