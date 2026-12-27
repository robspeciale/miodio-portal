-- =====================================================================
-- More AI providers (asked for by Rob, 2026-12-27).
--
-- Until now the portal knew three AI companies, written into the checks of
-- two tables. This file moves that list into a table, so a superadmin can
-- add a company on Team > AI > Providers without a code change.
--
-- What this file sets up, in plain words:
--
--   1. public.llm_companies    one row per AI company: its name, the web page
--                              where its API keys are managed and, for a
--                              company added on the screen, the address its
--                              API answers at. Never a key.
--   2. The tables with keys and models now point at that table instead of
--      holding their own fixed list. Model ids may also hold capital
--      letters, "/", ":" and "@", as other companies use them.
--   3. public.llm_company_add      adds a company with its first model.
--   4. public.llm_company_remove   takes an added company away again.
--   5. public.llm_company_key_save saves a tested key, but only when the
--                              company still has the address it was tested at.
--
-- Two safety rules:
--   * The API address of a company never changes while it has a key: the
--     key would then be sent to a different place. To change the address,
--     remove the company and add it again (the key goes with it).
--   * The database checks that the address starts with https. The server
--     checks much more, for every call (src/lib/ai/companies.ts and
--     src/lib/ai/providers.ts): it never calls a private address.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The companies
-- ---------------------------------------------------------------------

create table public.llm_companies (
  -- A short fixed id, e.g. "anthropic", "xai", "custom-acme-ai".
  provider    text primary key check (provider ~ '^[a-z][a-z0-9-]{1,59}$'),
  name        text not null check (length(btrim(name)) between 1 and 60),
  -- Where the company's API answers. Empty for the three built-in ones: their
  -- own packages know the address. Anything else speaks OpenAI's format.
  base_url    text check (length(base_url) <= 300 and base_url ~ '^https://[^[:space:]?#@]+$'),
  -- The page where the company's API keys are made and listed.
  keys_url    text not null check (length(keys_url) <= 300 and keys_url ~ '^https://[^[:space:]@]+$'),
  built_in    boolean not null default false,
  -- Set when an added company is removed. The row stays, because the cost
  -- log (never edited) still names its models.
  archived_at timestamptz,
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (built_in = (base_url is null)),
  check (not built_in or archived_at is null)
);
create trigger llm_companies_touch before update on public.llm_companies
  for each row execute function private.touch_updated_at();

-- The three the portal started with (key pages read 2026-12-27).
insert into public.llm_companies (provider, name, keys_url, built_in) values
  ('anthropic', 'Anthropic (Claude)', 'https://platform.claude.com/keys/api-keys', true),
  ('openai',    'OpenAI (GPT)',       'https://platform.openai.com/api-keys',      true),
  ('google',    'Google (Gemini)',    'https://aistudio.google.com/apikey',        true);

-- ---------------------------------------------------------------------
-- 2. Keys and models point at the companies
-- ---------------------------------------------------------------------

alter table private.llm_providers
  drop constraint llm_providers_provider_check,
  add constraint llm_providers_company_fkey foreign key (provider) references public.llm_companies (provider) on delete restrict;

alter table public.llm_models
  drop constraint llm_models_provider_check,
  drop constraint llm_models_api_model_id_check,
  add constraint llm_models_api_model_id_check check (api_model_id ~ '^[A-Za-z0-9@~][A-Za-z0-9@~._:/-]{1,119}$'),
  add constraint llm_models_company_fkey foreign key (provider) references public.llm_companies (provider) on delete restrict;

-- ---------------------------------------------------------------------
-- 3. Add a company
-- ---------------------------------------------------------------------

-- Adds a company together with its first model, because the test of a key
-- needs a model to call. Prices are micro-dollars per million tokens, like
-- everywhere else. A company that was removed before comes back with the new
-- details and without its old key. Needs llm.manage.
create function public.llm_company_add(
  p_provider text, p_name text, p_base_url text, p_keys_url text,
  p_api_model_id text, p_model_name text,
  p_input_micro_usd bigint, p_output_micro_usd bigint, p_cached_micro_usd bigint
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select private.viewing_org()) is not null or not private.has_permission('llm.manage', null) then
    raise exception 'Not allowed to manage AI providers' using errcode = 'insufficient_privilege';
  end if;

  -- Only a removed company may be written over. One that is in use, or one
  -- of the three built-in ones, is left alone (0 rows, so "not found").
  insert into public.llm_companies as c (provider, name, base_url, keys_url, created_by)
  values (p_provider, btrim(p_name), p_base_url, p_keys_url, (select auth.uid()))
  on conflict (provider) do update
    set name = excluded.name, base_url = excluded.base_url, keys_url = excluded.keys_url,
        created_by = excluded.created_by, archived_at = null
    where c.archived_at is not null;
  if not found then
    raise exception 'This AI provider is already there' using errcode = 'unique_violation';
  end if;
  -- An old key must never be sent to a new address.
  delete from private.llm_providers where provider = p_provider;

  insert into public.llm_models
    (provider, api_model_id, name, input_micro_usd, output_micro_usd, cached_micro_usd, prices_checked_on)
  values
    (p_provider, p_api_model_id, btrim(p_model_name), p_input_micro_usd, p_output_micro_usd, p_cached_micro_usd,
     (now() at time zone 'UTC')::date)
  on conflict (provider, api_model_id) do update
    set name = excluded.name, input_micro_usd = excluded.input_micro_usd, output_micro_usd = excluded.output_micro_usd,
        cached_micro_usd = excluded.cached_micro_usd, prices_checked_on = excluded.prices_checked_on, active = true;

  perform private.write_audit('llm_companies.add', null, 'llm_companies', p_provider,
    'Added the AI provider ' || btrim(p_name),
    jsonb_build_object('provider', p_provider, 'name', btrim(p_name), 'base_url', p_base_url));
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Remove an added company
-- ---------------------------------------------------------------------

-- Deletes its key, switches its models off and hides it. Refused for the
-- three built-in companies, and while a job, the spending settings or a
-- running split test still uses one of its models. Needs llm.manage.
create function public.llm_company_remove(p_provider text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_name text;
begin
  if (select private.viewing_org()) is not null or not private.has_permission('llm.manage', null) then
    raise exception 'Not allowed to manage AI providers' using errcode = 'insufficient_privilege';
  end if;
  select c.name into v_name from public.llm_companies c
   where c.provider = p_provider and not c.built_in and c.archived_at is null for update;
  if v_name is null then
    raise exception 'No such added AI provider' using errcode = 'check_violation';
  end if;
  if exists (
    select 1 from public.llm_models m
     where m.provider = p_provider
       and (exists (select 1 from public.llm_assignments a where m.id in (a.model_id, a.backup_model_id))
         or exists (select 1 from public.ai_settings s where m.id in (s.default_model_id, s.backup_model_id, s.saver_model_id))
         or exists (select 1 from public.ai_experiments e where e.status = 'running' and m.id in (e.model_a_id, e.model_b_id)))
  ) then
    raise exception 'A model of this AI provider is still in use' using errcode = 'foreign_key_violation';
  end if;

  delete from private.llm_providers where provider = p_provider;
  update public.llm_models set active = false where provider = p_provider and active;
  update public.llm_companies set archived_at = now() where provider = p_provider;
  perform private.write_audit('llm_companies.remove', null, 'llm_companies', p_provider,
    'Removed the AI provider ' || v_name, jsonb_build_object('provider', p_provider, 'name', v_name));
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Save a key that was tested at one address
-- ---------------------------------------------------------------------

-- Testing a key takes a few seconds. Meanwhile someone could remove the
-- company and add it again at another address. This function saves the key
-- (with llm_provider_save, which checks the rights and writes the audit
-- log) only when the address is still the tested one. The row lock makes a
-- removal wait until the key is saved, and then it deletes that key too.
create function public.llm_company_key_save(
  p_provider text, p_base_url text, p_key_last4 text, p_key text, p_sealed jsonb
) returns text
language plpgsql security definer set search_path = ''
as $$
begin
  if (select private.viewing_org()) is not null or not private.has_permission('llm.manage', null) then
    raise exception 'Not allowed to manage AI providers' using errcode = 'insufficient_privilege';
  end if;
  perform 1 from public.llm_companies c
   where c.provider = p_provider and c.archived_at is null and c.base_url is not distinct from p_base_url
     for share;
  if not found then
    raise exception 'This AI provider changed while its key was tested' using errcode = 'check_violation';
  end if;
  return public.llm_provider_save(p_provider, p_key_last4, p_key, p_sealed);
end;
$$;

revoke all on function public.llm_company_add(text, text, text, text, text, text, bigint, bigint, bigint),
  public.llm_company_remove(text), public.llm_company_key_save(text, text, text, text, jsonb) from public, anon;
grant execute on function public.llm_company_add(text, text, text, text, text, text, bigint, bigint, bigint),
  public.llm_company_remove(text), public.llm_company_key_save(text, text, text, text, jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- 6. Rights: the team and the server read; only the functions write
-- ---------------------------------------------------------------------
revoke all on public.llm_companies from public, anon, authenticated, service_role;
grant select on public.llm_companies to authenticated, service_role;
alter table public.llm_companies enable row level security;

create policy "llm_companies: team reads" on public.llm_companies for select to authenticated
  using ((select private.is_staff()));
-- The same two safety locks as on every other table.
create policy "llm_companies: staff need two-factor" on public.llm_companies as restrictive for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "llm_companies: read-only while viewing as (insert)" on public.llm_companies as restrictive for insert
  to authenticated with check ((select private.viewing_org()) is null);
create policy "llm_companies: read-only while viewing as (update)" on public.llm_companies as restrictive for update
  to authenticated using ((select private.viewing_org()) is null);
create policy "llm_companies: read-only while viewing as (delete)" on public.llm_companies as restrictive for delete
  to authenticated using ((select private.viewing_org()) is null);
