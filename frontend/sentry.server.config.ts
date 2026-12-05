// Next.js Node runtime. SENTRY_DSN is read at container start, not build.
import * as Sentry from "@sentry/nextjs";
import {
    describeReportingDestination,
    reportingDestination,
    serverSentryOptions,
} from "@/app/lib/errorReporting";

Sentry.init(serverSentryOptions("server", process.env));

// Say once where this deployment's reports go (server and browser alike), so
// the answer is in the container log rather than inferred from the bundle.
if (process.env.NODE_ENV !== "test") {
    const destination = reportingDestination(process.env);
    (destination.source === "invalid" ? console.warn : console.log)(describeReportingDestination(destination));
}
