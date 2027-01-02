-- People agree before they chat with our AI (answer A6 of the legal review).
--
-- Two places, two records:
--   * The website chat. The visitor has no account, so the consent is saved on
--     the chat itself: which notice they saw, and when they agreed. It is
--     deleted together with the chat.
--   * The portal's AI (the assistant in Messages, and the interview under "New
--     work"). The person is signed in, so the consent is saved once per person.
-- Only the version and the time are kept: no IP address, no browser details.
--
-- A version looks like "2027-01-02-en": the day the wording was last changed,
-- and the language they read it in (src/lib/ai-notice/text.ts).

-- ---------------------------------------------------------------------
-- 1. The website chat
-- ---------------------------------------------------------------------
alter table public.intake_sessions
  add column ai_notice_version text check (ai_notice_version ~ '^\d{4}-\d{2}-\d{2}-(en|es)$'),
  add column ai_notice_at timestamptz,
  -- Both or neither: a version without a time would prove nothing.
  add constraint intake_sessions_ai_notice_check check ((ai_notice_version is null) = (ai_notice_at is null));

-- ---------------------------------------------------------------------
-- 2. People with a portal account
-- ---------------------------------------------------------------------
create table public.ai_notice_agreements (
  user_id   uuid primary key references auth.users (id) on delete cascade,
  version   text not null check (version ~ '^\d{4}-\d{2}-\d{2}-(en|es)$'),
  agreed_at timestamptz not null default now()
);
comment on table public.ai_notice_agreements is
  'Who agreed to the notice shown before the portal''s AI, which wording, and when.';

-- Everyone may read their own row. Nobody writes the table directly: the
-- function below is the only way in.
revoke all on public.ai_notice_agreements from public, anon, authenticated, service_role;
grant select on public.ai_notice_agreements to authenticated, service_role;
alter table public.ai_notice_agreements enable row level security;
create policy "ai notice agreements: read own" on public.ai_notice_agreements for select to authenticated
  using (user_id = (select auth.uid()));
create policy "ai_notice_agreements: staff need two-factor" on public.ai_notice_agreements as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "ai_notice_agreements: read-only while viewing as (insert)" on public.ai_notice_agreements
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "ai_notice_agreements: read-only while viewing as (update)" on public.ai_notice_agreements
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "ai_notice_agreements: read-only while viewing as (delete)" on public.ai_notice_agreements
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- Called when the signed-in person clicks "Start chat". The person is always
-- the one signed in, and the time is the database's own, so neither can be
-- made up. Agreeing again to the same wording keeps the first time.
create function public.agree_to_ai_notice(p_version text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null or (select private.viewing_org()) is not null then
    raise exception 'Not allowed to agree for someone else' using errcode = 'insufficient_privilege';
  end if;
  insert into public.ai_notice_agreements as a (user_id, version)
  values ((select auth.uid()), p_version)
  on conflict (user_id) do update set version = excluded.version, agreed_at = now()
   where a.version <> excluded.version;
end;
$$;
revoke all on function public.agree_to_ai_notice(text) from public, anon, service_role;
grant execute on function public.agree_to_ai_notice(text) to authenticated;
