-- Migration date: 2026-12-05
--
-- The legal-research connector now serves Indian case law (Indian Kanoon)
-- instead of US case law.
--   1. Rename the per-workspace connector table and its constraints, indexes
--      and policies to the indiankanoon name (rename in place; guarded).
--   2. Clear the stored tokens: they were US provider tokens and are useless
--      for the new provider. The wipe runs only on the run that performs the
--      rename, so tokens saved afterwards survive a re-run.
--   3. Delete the old provider's rows from user_api_keys / org_api_keys and
--      re-create their provider checks with 'indiankanoon'.
--   4. Drop the US bulk-data index tables. The remaining bulk-data code path
--      in backend/src/lib/indiankanoon.ts is dead behind
--      COURTLISTENER_BULK_DATA_ENABLED (off by default) and is removed by the
--      follow-up task C1.

do $$
declare
  r record;
  old_word text := 'court' || 'listener';
  renamed boolean := false;
begin
  if to_regclass(format('public.user_%s_connections', old_word)) is not null
     and to_regclass('public.user_indiankanoon_connections') is null then
    execute format('alter table public.user_%s_connections rename to user_indiankanoon_connections',
      old_word);
    renamed := true;
  end if;

  if to_regclass('public.user_indiankanoon_connections') is not null then
    -- Constraints (a unique constraint's index is renamed with it).
    for r in
      select * from (values
        ('user_courtlistener_connections_key_check', 'user_indiankanoon_connections_key_check'),
        ('user_courtlistener_connections_workspace_key', 'user_indiankanoon_connections_workspace_key'),
        ('user_courtlistener_connections_workspace_member_fkey', 'user_indiankanoon_connections_workspace_member_fkey')
      ) as t(old_name, new_name)
    loop
      if exists (
        select 1 from pg_constraint c1
        where c1.conrelid = 'public.user_indiankanoon_connections'::regclass
          and c1.conname = r.old_name
      ) and not exists (
        select 1 from pg_constraint c2
        where c2.conrelid = 'public.user_indiankanoon_connections'::regclass
          and c2.conname = r.new_name
      ) then
        execute format('alter table public.user_indiankanoon_connections rename constraint %I to %I',
          r.old_name, r.new_name);
      end if;
    end loop;

    -- Standalone index.
    if to_regclass('public.idx_user_courtlistener_connections_org') is not null
       and to_regclass('public.idx_user_indiankanoon_connections_org') is null then
      alter index public.idx_user_courtlistener_connections_org
        rename to idx_user_indiankanoon_connections_org;
    end if;

    -- Policies.
    for r in
      select p.policyname
      from pg_policies p
      where p.schemaname = 'public'
        and p.tablename = 'user_indiankanoon_connections'
        and p.policyname like '%' || old_word || '%'
    loop
      if not exists (
        select 1 from pg_policies p2
        where p2.schemaname = 'public'
          and p2.tablename = 'user_indiankanoon_connections'
          and p2.policyname = replace(r.policyname, old_word, 'indiankanoon')
      ) then
        execute format('alter policy %I on public.user_indiankanoon_connections rename to %I',
          r.policyname, replace(r.policyname, old_word, 'indiankanoon'));
      end if;
    end loop;

    -- The three token columns are nullable and constrained to be null
    -- together, so clearing them keeps the key check satisfied.
    if renamed then
      update public.user_indiankanoon_connections
      set encrypted_key = null,
          iv = null,
          auth_tag = null,
          enabled = false;
    end if;
  end if;

  -- Old provider rows must go before the provider checks are re-created.
  delete from public.user_api_keys where provider = old_word;
  delete from public.org_api_keys where provider = old_word;
end $$;

alter table public.user_api_keys
  drop constraint if exists user_api_keys_provider_check;
alter table public.user_api_keys
  add constraint user_api_keys_provider_check
  check (provider in ('claude', 'gemini', 'openai', 'mistral', 'openrouter', 'vercel', 'opencode-go', 'bedrock', 'azure', 'azure-foundry', 'vertex', 'xai', 'custom', 'indiankanoon', 'brave', 'tavily', 'deepseek'));

alter table public.org_api_keys
  drop constraint if exists org_api_keys_provider_check;
alter table public.org_api_keys
  add constraint org_api_keys_provider_check
  check (provider in ('claude', 'gemini', 'openai', 'mistral', 'openrouter', 'vercel', 'opencode-go', 'bedrock', 'azure', 'azure-foundry', 'vertex', 'xai', 'custom', 'indiankanoon', 'brave', 'tavily', 'deepseek'));

drop table if exists public.courtlistener_citation_index;
drop table if exists public.courtlistener_opinion_cluster_index;
