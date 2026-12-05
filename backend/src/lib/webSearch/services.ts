import { brave } from "./brave";
import { deepseek } from "./deepseek";
import { duckduckgo } from "./duckduckgo";
import { firecrawl } from "./firecrawl";
import type { KeylessWebSearchBackend, WebSearchBackend } from "./settings";
import { tavily } from "./tavily";
import type { SearchService } from "./types";

export const SEARCH_SERVICES: Record<WebSearchBackend, SearchService> = {
    brave,
    tavily,
    deepseek,
    firecrawl,
};

export const KEYLESS_SEARCH_SERVICES: Record<
    KeylessWebSearchBackend,
    SearchService<null>
> = { duckduckgo };
