-- Migration date: 2026-12-05
--
-- Rename the workflow catalog objects from their legacy product-name prefix to
-- pandian_*. Every step is guarded, so the file is safe to re-run and is a
-- no-op on a fresh install (schema.sql already uses the final names).
--
-- Renames carry over RLS state, grants, ownership, foreign keys and indexes.
-- plpgsql bodies refer to objects by name, so every function whose name or
-- body mentions the old prefix is updated: a function with the old prefix in
-- its name is renamed in place (ALTER FUNCTION ... RENAME keeps the same
-- object, so owner, ACL and comment survive), then a body that mentions the
-- prefix is re-created from its own definition with the prefix replaced (this
-- also moves the departure GUC names). CREATE OR REPLACE on an unchanged name
-- keeps a function's owner, ACL, security-definer flag and search_path.

do $$
declare
  r record;
  old_prefix text := 'mi' || 'ke';
begin
  -- Tables.
  for r in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and c.relname like old_prefix || '\_workflow%'
  loop
    if to_regclass(format('public.%I', replace(r.relname, old_prefix, 'pandian'))) is null then
      execute format('alter table public.%I rename to %I',
        r.relname, replace(r.relname, old_prefix, 'pandian'));
    end if;
  end loop;

  -- Columns.
  for r in
    select c.relname, a.attname
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and not a.attisdropped
      and a.attname = old_prefix || '_workflow_id'
  loop
    if not exists (
      select 1 from pg_attribute a2
      where a2.attrelid = format('public.%I', r.relname)::regclass
        and a2.attname = 'pandian_workflow_id'
        and not a2.attisdropped
    ) then
      execute format('alter table public.%I rename column %I to pandian_workflow_id',
        r.relname, r.attname);
    end if;
  end loop;

  -- Constraints (renaming a primary-key or unique constraint also renames its
  -- index).
  for r in
    select con.conname, con.conrelid::regclass as tbl
    from pg_constraint con
    join pg_namespace n on n.oid = con.connamespace
    where n.nspname = 'public'
      and con.conrelid <> 0
      and con.conname like old_prefix || '\_workflow%'
  loop
    if not exists (
      select 1 from pg_constraint c2
      where c2.conrelid = r.tbl
        and c2.conname = replace(r.conname, old_prefix, 'pandian')
    ) then
      execute format('alter table %s rename constraint %I to %I',
        r.tbl, r.conname, replace(r.conname, old_prefix, 'pandian'));
    end if;
  end loop;

  -- Standalone indexes.
  for r in
    select i.indexname
    from pg_indexes i
    where i.schemaname = 'public'
      and i.indexname like old_prefix || '\_workflow%'
  loop
    if to_regclass(format('public.%I', replace(r.indexname, old_prefix, 'pandian'))) is null then
      execute format('alter index public.%I rename to %I',
        r.indexname, replace(r.indexname, old_prefix, 'pandian'));
    end if;
  end loop;

  -- Functions. A function whose name carries the old prefix is renamed in
  -- place (same object: owner, ACL and comment are kept), unless a function
  -- with the new name and arguments already exists. Then, if its body also
  -- mentions the old prefix, it is re-created from its own definition with the
  -- prefix replaced (CREATE OR REPLACE on the same name keeps owner and ACL).
  for r in
    select p.oid,
           p.proname,
           p.oid::regprocedure::text as signature,
           p.prosrc like '%' || old_prefix || '%' as body_has_prefix
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and (p.proname like '%' || old_prefix || '%'
           or p.prosrc like '%' || old_prefix || '%')
  loop
    if r.proname like '%' || old_prefix || '%' then
      if to_regprocedure(replace(r.signature, old_prefix, 'pandian')) is not null then
        continue;
      end if;
      execute format('alter function %s rename to %I',
        r.oid::regprocedure, replace(r.proname, old_prefix, 'pandian'));
    end if;
    if r.body_has_prefix then
      execute replace(pg_get_functiondef(r.oid), old_prefix, 'pandian');
    end if;
  end loop;
end $$;

-- The rename keeps the function's ACL; this block re-asserts schema.sql's
-- lockdown for parity.
do $$
begin
  if to_regprocedure('public.replace_pandian_workflows(text, jsonb)') is not null then
    revoke all on function public.replace_pandian_workflows(text, jsonb)
      from public, anon, authenticated;
    grant execute
      on function public.replace_pandian_workflows(text, jsonb)
      to service_role;
  end if;
end $$;
