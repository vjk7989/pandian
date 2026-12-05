import { describe, expect, expectTypeOf, it } from "vitest";
import type {
    CaseCitationEvent,
    IndianKanoonCaseSummary,
    IndianKanoonCitationResult,
    IndianKanoonConnectorStatus,
    IndianKanoonToolEvent,
} from "@pandian/contracts";
import type { UserProfile } from "@/app/lib/pandianApi";
import type { useUserProfile } from "@/app/contexts/UserProfileContext";

// Type-level guard for the retired bulk-data wire fields. These checks run
// under `npm run typecheck --prefix frontend` (tsc includes test files): each
// `@ts-expect-error` fails the build if the field comes back.

type ContextProfile = NonNullable<ReturnType<typeof useUserProfile>["profile"]>;

type HasKey<T, K extends PropertyKey> = K extends keyof T ? true : false;

describe("Indian Kanoon wire types", () => {
    it("the connector status has no bulkData", () => {
        expectTypeOf<HasKey<IndianKanoonConnectorStatus, "bulkData">>().toEqualTypeOf<false>();
        const status = {} as IndianKanoonConnectorStatus;
        // @ts-expect-error bulkData was removed from the connector status.
        void status.bulkData;
        expectTypeOf<IndianKanoonConnectorStatus["tokenSource"]>().toEqualTypeOf<
            "user" | "org" | null
        >();
    });

    it("the API and context profiles have no indianKanoonBulkData", () => {
        expectTypeOf<HasKey<UserProfile, "indianKanoonBulkData">>().toEqualTypeOf<false>();
        expectTypeOf<HasKey<ContextProfile, "indianKanoonBulkData">>().toEqualTypeOf<false>();
        const api = {} as UserProfile;
        const context = {} as ContextProfile;
        // @ts-expect-error indianKanoonBulkData was removed from the API profile.
        void api.indianKanoonBulkData;
        // @ts-expect-error indianKanoonBulkData was removed from the context profile.
        void context.indianKanoonBulkData;
    });

    it("no Indian Kanoon event carries a bulk-data or US-only field", () => {
        type AnyKey<U> = U extends unknown ? keyof U : never;
        type EventKeys = AnyKey<IndianKanoonToolEvent> | keyof CaseCitationEvent;
        expectTypeOf<HasKey<{ [K in EventKeys]: true }, "bulkData">>().toEqualTypeOf<false>();
        expectTypeOf<HasKey<{ [K in EventKeys]: true }, "bulk_data">>().toEqualTypeOf<false>();
        expectTypeOf<HasKey<{ [K in EventKeys]: true }, "docket_id">>().toEqualTypeOf<false>();
        expectTypeOf<HasKey<{ [K in EventKeys]: true }, "court_id">>().toEqualTypeOf<false>();
    });

    it("search and verify rows carry the Indian fields the chat shows", () => {
        expectTypeOf<IndianKanoonCaseSummary>().toMatchTypeOf<{
            cluster_id: number;
            court: string | null;
            date: string | null;
            citation_count: number | null;
            url: string;
        }>();
        expectTypeOf<IndianKanoonCitationResult["status"]>().toEqualTypeOf<
            "ok" | "ambiguous" | "not_found" | "invalid" | "web_match"
        >();
        // Keeps vitest from reporting an empty test file.
        expect(true).toBe(true);
    });
});
