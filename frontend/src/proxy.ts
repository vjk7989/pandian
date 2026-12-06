import { NextResponse, type NextRequest } from "next/server";
import { hostAllowed } from "@pandian/client";

/**
 * DNS-rebinding guard for the web app (ADR-19), the Next.js counterpart of the
 * backend's middleware/hostGuard.ts: in single-user local mode every request
 * is the local user, so a request addressed to any name other than localhost,
 * 127.0.0.1, ::1 or a PANDIAN_ALLOWED_HOSTS entry is refused before a page
 * renders or the /api gateway forwards it. Runs on every request. With
 * PANDIAN_SINGLE_USER=0 (hosted, multi-user) it does nothing.
 *
 * The decision lives in @pandian/client (hostAllow.ts), mirrored in the
 * backend; only Host is read, never X-Forwarded-Host.
 */
export function proxy(request: NextRequest): NextResponse {
    if (hostAllowed(request.headers.get("host") ?? undefined, process.env)) {
        return NextResponse.next();
    }
    const { pathname } = request.nextUrl;
    if (pathname === "/api" || pathname.startsWith("/api/") || pathname.startsWith("/monitoring")) {
        return NextResponse.json(
            {
                code: "host_not_allowed",
                detail: "This server only answers requests addressed to a local name.",
            },
            { status: 421 },
        );
    }
    return new NextResponse("Misdirected request: this server only answers requests addressed to a local name.", {
        status: 421,
        headers: { "content-type": "text/plain; charset=utf-8" },
    });
}
