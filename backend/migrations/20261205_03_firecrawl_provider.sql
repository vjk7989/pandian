-- Migration date: 2026-12-05
--
-- Firecrawl joins brave, tavily and deepseek as a web-search provider: allow
-- 'firecrawl' in the provider checks of user_api_keys and org_api_keys.

alter table public.user_api_keys
  drop constraint if exists user_api_keys_provider_check;
alter table public.user_api_keys
  add constraint user_api_keys_provider_check
  check (provider in ('claude', 'gemini', 'openai', 'mistral', 'openrouter', 'vercel', 'opencode-go', 'bedrock', 'azure', 'azure-foundry', 'vertex', 'xai', 'custom', 'indiankanoon', 'brave', 'tavily', 'deepseek', 'firecrawl'));

alter table public.org_api_keys
  drop constraint if exists org_api_keys_provider_check;
alter table public.org_api_keys
  add constraint org_api_keys_provider_check
  check (provider in ('claude', 'gemini', 'openai', 'mistral', 'openrouter', 'vercel', 'opencode-go', 'bedrock', 'azure', 'azure-foundry', 'vertex', 'xai', 'custom', 'indiankanoon', 'brave', 'tavily', 'deepseek', 'firecrawl'));
