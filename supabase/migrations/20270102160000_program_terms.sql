-- =====================================================================
-- Partner and customer referral terms (January 2, 2027 texts): part 1.
--
-- Makes the referral program follow the new terms. In short:
--   1. Acceptance. Nobody earns a NEW reward until they accepted the
--      current terms with the checkbox. Each acceptance is kept as proof:
--      version, the exact checkbox words, time, account, IP and browser.
--      Partners who accepted the old draft must accept again.
--   2. Who gets the referral. The last valid link wins, inside a window
--      (setting cookie_days, 90). If the newest link is not valid, the
--      newest earlier valid one wins. A typed code beats a link; an approved
--      registered lead beats both. Someone MioDio already knew before the
--      first link counts for nobody.
--   3. Taking a reward back. A refund or lost dispute cancels a reward only
--      inside the hold (setting hold_days, 30). After that, only the team
--      can take it back, for an error or fraud, with a written reason.
--   4. Cash or credit. Customers: credit only. Partners: a choice for EACH
--      reward; cash only with a W-9 on file; credit is final.
--   5. Amounts. A change never touches a referral already made.
--
-- What is NOT changed: rewards already on file. They keep their amount,
-- their status and their dates.
--
-- Terms text: src/lib/referrals/terms/. Tests: tests/db/program-terms.test.ts.
-- Part 2 (ending a program, closing an account): 20270102161000.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Ended programs, closed accounts, and credit that is about to end
-- ---------------------------------------------------------------------
-- (The functions that fill these are in part 2, 20270102161000.)

-- One row once MioDio ended a program. No row: the program runs.
create table private.program_endings (
  program  text primary key check (program in ('partner', 'client')),
  ended_at timestamptz not null default now(),
  ended_by uuid references auth.users (id) on delete set null,
  note     text check (length(note) <= 1000)
);

-- One row per closed account, with what was shown and confirmed.
--   kind           client (a customer's company) | partner (one person)
--   side           holder (they closed it) | miodio (the team did)
--   reason, note   the team's reason; needed when side is miodio
--   balance_cents  the unused credit at that moment (shown on the screen)
--   warning_text   the exact warning the holder confirmed
--   credit_result  ended | forfeited (fraud or breach) | notice (60 days)
--   done_at        the team finished the rest (plans, files, the company)
create table private.account_closings (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('client', 'partner')),
  org_id        uuid references public.organizations (id) on delete set null,
  referrer_id   uuid references public.referrers (id) on delete set null,
  name          text not null,
  side          text not null check (side in ('holder', 'miodio')),
  reason        text check (reason in ('fraud', 'breach', 'other')),
  note          text check (length(note) <= 1000),
  balance_cents bigint not null check (balance_cents >= 0),
  warning_text  text,
  credit_result text not null check (credit_result in ('ended', 'forfeited', 'notice')),
  user_id       uuid references auth.users (id) on delete set null,
  email         text,
  ip            inet,
  ip_source     text,
  user_agent    text check (length(user_agent) <= 400),
  confirmed_at  timestamptz not null default now(),
  done_at       timestamptz,
  done_by       uuid references auth.users (id) on delete set null,
  check (side <> 'miodio' or (reason is not null and length(btrim(note)) > 0)),
  check (side <> 'holder' or warning_text is not null)
);
create index account_closings_org_idx      on private.account_closings (org_id);
create index account_closings_referrer_idx on private.account_closings (referrer_id);
alter table private.program_endings  enable row level security;
alter table private.account_closings enable row level security;
revoke all on private.program_endings, private.account_closings from public, anon, authenticated, service_role;

-- Credit that will end: why, and when its holder was told. Its last day is
-- credits.ends_at (already respected by billing). It is set only when the
-- notice email goes out, so nobody gets less than the 60 days.
alter table public.credits
  add column notice_cause   text check (notice_cause in ('program_end', 'account_closed')),
  add column notice_sent_at timestamptz;
create index credits_notice_idx on public.credits (org_id) where notice_cause is not null and notice_sent_at is null;

-- Is this program still running?
create function private.program_running(p_type text) returns boolean
language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from private.program_endings e where e.program = p_type) $$;
revoke all on function private.program_running(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 1. Versions and proof of acceptance
-- ---------------------------------------------------------------------

-- The version people must have accepted. A new version: change it here (in a
-- new migration) and in src/lib/referrals/terms/versions.ts together.
create function private.program_terms_version(p_type text) returns text
language sql immutable set search_path = ''
as $$ select case p_type when 'partner' then '2027-01-partner' when 'client' then '2027-01-referral' end $$;

-- The exact words next to the checkbox, kept with every acceptance. They
-- live here so a person cannot send us different ones.
create function private.program_checkbox_text(p_type text) returns text
language sql immutable set search_path = ''
as $$
  select case p_type
    when 'partner' then 'I have read and agree to the MioDio Partner Program Terms. I understand I am an independent contractor, I must clearly disclose that I earn a commission whenever I promote MioDio, and MioDio may change or end the program at any time. I understand that a reward taken as MioDio credit cannot be switched back to cash.'
    when 'client' then 'I have read and agree to the MioDio Customer Referral Terms. I understand rewards are account credit only, with no cash value, and that unused credit will end if I close my account after confirming the warning shown in the portal.'
  end
$$;

-- The proof. No API role can read or write it; the functions below add rows
-- and nothing changes them. Links are emptied when an account is removed,
-- but the email stays, so the proof outlives the account.
create table private.program_acceptances (
  id             uuid primary key default gen_random_uuid(),
  program        text not null check (program in ('partner', 'client')),
  terms_version  text not null,
  checkbox_text  text not null,
  user_id        uuid references auth.users (id) on delete set null,
  email          text not null,
  org_id         uuid references public.organizations (id) on delete set null,
  referrer_id    uuid references public.referrers (id) on delete set null,
  application_id uuid references public.partner_applications (id) on delete set null,
  ip             inet,
  ip_source      text,
  user_agent     text check (length(user_agent) <= 400),
  accepted_at    timestamptz not null default now()
);
create index program_acceptances_user_idx        on private.program_acceptances (user_id);
create index program_acceptances_org_idx         on private.program_acceptances (org_id);
create index program_acceptances_referrer_idx    on private.program_acceptances (referrer_id);
create index program_acceptances_application_idx on private.program_acceptances (application_id);
alter table private.program_acceptances enable row level security;
revoke all on private.program_acceptances from public, anon, authenticated, service_role;

-- Has this referrer accepted the current terms?
create function private.referrer_accepted(p_referrer uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.referrers f
                  where f.id = p_referrer and f.terms_accepted_at is not null
                    and f.terms_version = private.program_terms_version(f.type))
$$;

-- Saves one acceptance (used by every door below). The IP is the one our
-- server signed (private.client_address), or the one the website's form
-- route saw (p_ip).
create function private.program_acceptance_add(
  p_program text, p_email text, p_org uuid, p_referrer uuid, p_application uuid, p_user_agent text, p_ip inet default null
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_addr record;
begin
  select * into v_addr from private.client_address();
  insert into private.program_acceptances (program, terms_version, checkbox_text, user_id, email, org_id, referrer_id,
                                           application_id, ip, ip_source, user_agent)
  values (p_program, private.program_terms_version(p_program), private.program_checkbox_text(p_program),
          (select auth.uid()), p_email, p_org, p_referrer, p_application,
          coalesce(p_ip, v_addr.ip), case when p_ip is not null then 'site_form' else v_addr.source end,
          left(p_user_agent, 400));
end;
$$;

revoke all on function private.program_terms_version(text), private.program_checkbox_text(text),
  private.referrer_accepted(uuid), private.program_acceptance_add(text, text, uuid, uuid, uuid, text, inet)
  from public, anon, authenticated, service_role;

-- A customer joins (or accepts a new version) on "Refer and earn". Only the
-- company's Owner may (Referral Terms 1.1), and only a current customer
-- (2.1). Makes the company's referrer row; its code is made by
-- referral_my_program right after.
create function public.referral_accept_terms(p_org uuid, p_version text, p_user_agent text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref uuid;
begin
  perform private.referral_not_viewing();
  if (select private.is_staff()) or not private.has_permission('referrals.payout_choice', p_org) then
    raise exception 'Only the Owner can accept' using errcode = 'insufficient_privilege';
  end if;
  if p_version is distinct from private.program_terms_version('client') then
    raise exception 'These terms changed: read them again' using errcode = 'invalid_parameter_value';
  end if;
  if not private.program_running('client')
     or not exists (select 1 from public.organizations o where o.id = p_org and o.status = 'client') then
    raise exception 'Only current customers can refer' using errcode = 'check_violation';
  end if;
  insert into public.referrers (type, org_id) values ('client', p_org) on conflict (org_id) do nothing;
  update public.referrers set terms_accepted_at = now(), terms_version = p_version
   where org_id = p_org and type = 'client' returning id into v_ref;
  perform private.program_acceptance_add('client', (select u.email from auth.users u where u.id = (select auth.uid())), p_org, v_ref, null, p_user_agent);
end;
$$;

-- A partner accepts the current terms on /partner.
create function public.partner_accept_terms(p_version text, p_user_agent text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref uuid := (select private.my_partner_id());
begin
  perform private.referral_not_viewing();
  if v_ref is null then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_version is distinct from private.program_terms_version('partner') then
    raise exception 'These terms changed: read them again' using errcode = 'invalid_parameter_value';
  end if;
  update public.referrers set terms_accepted_at = now(), terms_version = p_version where id = v_ref;
  perform private.program_acceptance_add('partner', (select u.email from auth.users u where u.id = (select auth.uid())), null, v_ref, null, p_user_agent);
end;
$$;

-- Applying now checks the version and keeps the proof. (Dropped and made
-- again because they take more inputs: the browser, and for the website's
-- form the visitor's IP.)
drop function public.partner_apply(text, text, text, text, text);
create function public.partner_apply(p_name text, p_brand text, p_website text, p_promotion text, p_terms_version text,
                                     p_user_agent text default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text;
  v_id    uuid;
begin
  perform private.referral_not_viewing();
  if (select private.is_staff()) then
    raise exception 'The team cannot apply' using errcode = 'insufficient_privilege';
  end if;
  if p_terms_version is distinct from private.program_terms_version('partner') then
    raise exception 'These terms changed: read them again' using errcode = 'invalid_parameter_value';
  end if;
  select lower(u.email) into v_email from auth.users u
   where u.id = (select auth.uid()) and u.email_confirmed_at is not null;
  if v_email is null then
    raise exception 'Confirm your email first' using errcode = 'insufficient_privilege';
  end if;
  v_id := private.partner_application_insert((select auth.uid()), v_email, p_name, p_brand, p_website, p_promotion,
                                             p_terms_version, 'portal');
  perform private.program_acceptance_add('partner', v_email, null, null, v_id, p_user_agent);
  return v_id;
end;
$$;

drop function public.partner_apply_public(text, text, text, text, text, text);
create function public.partner_apply_public(p_email text, p_name text, p_brand text, p_website text, p_promotion text,
                                            p_terms_version text, p_user_agent text default null, p_ip inet default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_terms_version is distinct from private.program_terms_version('partner') then
    raise exception 'These terms changed: read them again' using errcode = 'invalid_parameter_value';
  end if;
  v_id := private.partner_application_insert(null, p_email, p_name, p_brand, p_website, p_promotion, p_terms_version, 'site');
  perform private.program_acceptance_add('partner', lower(btrim(p_email)), null, null, v_id, p_user_agent, p_ip);
  return v_id;
end;
$$;

-- The client's program page. It no longer makes anything until the Owner
-- accepted: before that it answers {accepted: false} and no code (Referral
-- Terms 1.3: the link comes after joining).
create or replace function public.referral_my_program(p_org uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref      public.referrers;
  v_code     text;
  v_accepted boolean;
  v_customer boolean;
begin
  if not private.has_permission('referrals.share', p_org) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select * into v_ref from public.referrers where org_id = p_org and type = 'client';
  v_accepted := coalesce(private.referrer_accepted(v_ref.id), false);
  v_customer := exists (select 1 from public.organizations o where o.id = p_org and o.status = 'client');
  select c.code into v_code from public.referral_codes c where c.referrer_id = v_ref.id and c.is_primary;
  if v_accepted and v_code is null and (select private.viewing_org()) is null then
    -- A fresh random code; try again on the rare clash with an existing one.
    loop
      v_code := substr(md5(gen_random_uuid()::text), 1, 8);
      begin
        insert into public.referral_codes (referrer_id, code) values (v_ref.id, v_code);
        exit;
      exception when unique_violation then
        -- another code took this one: draw again
      end;
    end loop;
  end if;
  return jsonb_build_object(
    'referrer_id', v_ref.id, 'code', v_code, 'reward_form', 'credit', 'status', coalesce(v_ref.status, 'active'),
    'accepted', v_accepted, 'is_customer', v_customer,
    'can_accept', private.has_permission('referrals.payout_choice', p_org),
    'running', private.program_running('client'),
    'clicks', (select count(*) from public.referral_clicks k where k.referrer_id = v_ref.id));
end;
$$;

-- ---------------------------------------------------------------------
-- 2. The gate: who may earn a new reward
-- ---------------------------------------------------------------------

-- Runs before any reward is saved, whoever saves it. A reward for a referrer
-- who is paused, removed, or has not accepted the current terms, or whose
-- program has ended, is simply not made. Rewards already on file are not
-- touched.
create function private.reward_earnings_gate() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.referrer_accepted(new.referrer_id)
     or not exists (select 1 from public.referrers f where f.id = new.referrer_id and f.status = 'active'
                      and private.program_running(f.type)) then
    return null;
  end if;
  return new;
end;
$$;
create trigger reward_earnings_gate before insert on public.reward_earnings
  for each row execute function private.reward_earnings_gate();
revoke all on function private.reward_earnings_gate() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Which referrer a new lead belongs to
-- ---------------------------------------------------------------------

-- The first time MioDio had contact with this person: a site chat, a
-- booking, or a portal account in another company. Null: never.
create function private.referral_first_contact(p_org uuid, p_email text) returns timestamptz
language sql stable security definer set search_path = ''
as $$
  select least(
    (select min(s.created_at) from public.intake_sessions s where s.org_id = p_org or lower(s.email) = lower(p_email)),
    (select min(b.created_at) from public.bookings b where b.org_id = p_org or lower(b.attendee_email) = lower(p_email)),
    (select min(m.created_at) from public.org_members m join auth.users u on u.id = m.user_id
      where lower(u.email) = lower(p_email) and m.org_id <> p_org))
$$;
revoke all on function private.referral_first_contact(uuid, text) from public, anon, authenticated, service_role;

-- Links a NEW lead company to its referrer, right after the lead account
-- was made (src/lib/capture/writes.ts).
--   p_links  the codes this browser used, newest first:
--            [{"code": "acme", "at": "<time>", "typed": false}, ...]
--            (src/lib/referrals/code.ts reads them from the cookie)
-- Order: an approved registered lead; then codes the person typed; then
-- links, newest first. The first VALID one wins: the code exists, its
-- referrer is active, it is not their own company, and (for a link) it was
-- used inside the window. A code saved with the site chat counts from the
-- moment the chat began, because starting a chat is one of the steps that
-- must happen inside the window.
-- Answers {"referral_id", "referrer_org", "held"} or null.
create function public.referral_attribute_new_lead(p_org uuid, p_user uuid, p_links jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_email   text;
  v_name    text;
  v_claim   public.referral_claims;
  v_ref     uuid;
  v_how     text;
  v_rule    uuid;
  v_first   timestamptz;
  v_contact timestamptz;
  v_held    boolean;
  v_id      uuid;
  v_window  interval := make_interval(days => private.referral_setting('cookie_days', 90));
  k         record;
begin
  if exists (select 1 from public.referrals where org_id = p_org) then return null; end if;
  select lower(u.email), private.referral_first_name(coalesce(p.display_name,
           u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'))
    into v_email, v_name
    from auth.users u left join public.profiles p on p.user_id = u.id
   where u.id = p_user;
  if v_email is null then return null; end if;

  -- 1. A running reservation for this address. It keeps the amount that was
  --    in effect when the lead was approved.
  select c.* into v_claim from public.referral_claims c
    join public.referrals r on r.claim_id = c.id and r.status = 'reserved' and r.reserved_until > now()
   where c.email = v_email and c.status = 'approved'
   order by c.reviewed_at desc limit 1;
  if v_claim.id is not null then
    v_ref := v_claim.referrer_id;
    v_how := 'registered';
    if private.referral_is_self(v_ref, v_email) then return null; end if;
    -- The placeholder company made at approval hands its referral over.
    update public.referrals set status = 'ended', ended_at = now()
     where claim_id = v_claim.id and status = 'reserved' returning rule_id into v_rule;
  else
    -- 2. Typed codes, then links, newest first. A code with no known time
    --    (an old cookie) goes last.
    for k in
      with used as (
        select l ->> 'code' as code, (l ->> 'at')::timestamptz as at, coalesce((l ->> 'typed')::boolean, false) as typed
          from jsonb_array_elements(coalesce(p_links, '[]'::jsonb)) l
         where l ->> 'at' is null or (l ->> 'at')::timestamptz > now() - v_window
        union all
        select s.referral_code, s.created_at, false from public.intake_sessions s
         where s.org_id = p_org and s.referral_code is not null)
      select u.code, u.at, u.typed, c.referrer_id from used u
        join public.referral_codes c on lower(c.code) = lower(u.code)
        join public.referrers f on f.id = c.referrer_id and f.status = 'active' and private.program_running(f.type)
       order by u.typed desc, u.at desc nulls last
    loop
      if private.referral_is_self(k.referrer_id, v_email) then continue; end if;
      if v_ref is null then v_ref := k.referrer_id; end if;
      v_first := least(v_first, k.at);
    end loop;
    if v_ref is null then return null; end if;
    v_how := 'link';
    -- Someone MioDio already knew before the first link is not a new customer.
    v_contact := private.referral_first_contact(p_org, v_email);
    if v_contact < v_first then return null; end if;
  end if;

  v_held := private.referral_same_domain(v_ref, v_email);
  insert into public.referrals (referrer_id, org_id, attribution, status, held_reason, rule_id, first_name, claim_id)
  values (v_ref, p_org, v_how, case when v_held then 'held' else 'active' end,
          case when v_held then 'same_domain' end, coalesce(v_rule, private.referral_current_rule(v_ref)),
          coalesce(v_name, private.referral_first_name(v_claim.name)), v_claim.id)
  returning id into v_id;
  return jsonb_build_object('referral_id', v_id,
    'referrer_org', (select org_id from public.referrers where id = v_ref), 'held', v_held);
end;
$$;

-- The old shape (one code, no time) keeps working while the new code goes
-- live. Nothing in the repository calls it any more.
create or replace function public.referral_attribute_new_lead(p_org uuid, p_user uuid, p_cookie_code text) returns jsonb
language sql security definer set search_path = ''
as $$
  select public.referral_attribute_new_lead(p_org, p_user,
    case when p_cookie_code is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object('code', p_cookie_code)) end)
$$;

-- ---------------------------------------------------------------------
-- 4. Taking a reward back
-- ---------------------------------------------------------------------

-- reversal_reason gains 'error' and 'fraud'; the team's words are kept with
-- the reward (and out of the audit log).
-- credit_owed_cents: credit that was already spent when its reward was taken
-- back. It comes off the referrer's next credit rewards.
-- offset_cents: how much of THIS reward was used to settle such a debt.
-- chosen_form: what the partner picked for this reward (null: no choice yet).
alter table public.reward_earnings
  drop constraint reward_earnings_reversal_reason_check,
  add constraint reward_earnings_reversal_reason_check
    check (reversal_reason in ('refund', 'dispute', 'team', 'error', 'fraud')),
  add column reversal_note text check (length(reversal_note) <= 1000),
  add column reversed_by   uuid references auth.users (id) on delete set null,
  add column offset_cents  integer not null default 0 check (offset_cents >= 0),
  add column chosen_form   text check (chosen_form in ('credit', 'cash')),
  add constraint reward_earnings_reason_written
    check (reversal_reason not in ('error', 'fraud') or length(btrim(reversal_note)) > 0);
create index reward_earnings_reversed_by_idx on public.reward_earnings (reversed_by);
alter table public.referrers add column credit_owed_cents integer not null default 0 check (credit_owed_cents >= 0);
insert into private.audit_redacted_columns (table_name, column_name) values ('reward_earnings', 'reversal_note');

-- Voids a credit and answers how much of it was already spent.
create function private.referral_void_credit(p_credit uuid) returns integer
language plpgsql security definer set search_path = ''
as $$
begin
  update public.credits set status = 'void' where id = p_credit;
  return coalesce((select sum(i.credit_applied_cents) from public.invoices i
                    where i.credit_id = p_credit and i.status <> 'void'), 0);
end;
$$;
revoke all on function private.referral_void_credit(uuid) from public, anon, authenticated, service_role;

-- A refund or a lost dispute: only rewards still in their hold are
-- cancelled. A dispute counts from the day it was OPENED (that is when the
-- bank takes the money back), so one opened inside the hold and lost later
-- still cancels; the daily job keeps such a reward waiting meanwhile.
create or replace function public.referral_reverse_invoice(p_invoice uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_when  timestamptz := now();
  v_count integer;
begin
  if p_reason not in ('refund', 'dispute') then
    raise exception 'Unknown reason' using errcode = 'invalid_parameter_value';
  end if;
  if p_reason = 'dispute' then
    v_when := coalesce((select min(p.created_at) from public.payments p
                         where p.invoice_id = p_invoice and p.kind = 'dispute'), now());
  end if;
  update public.reward_earnings
     set status = 'reversed', reversed_at = now(), reversal_reason = p_reason
   where invoice_id = p_invoice and status = 'pending' and payable_at > v_when;
  get diagnostics v_count = row_count;
  -- credit_used stays in the answer for the callers; it is always 0 now,
  -- because a reward in its hold was never turned into credit.
  return jsonb_build_object('reversed', v_count, 'credit_used', 0);
end;
$$;

-- The team takes one reward back: paid in error, or obtained by fraud or a
-- breach of the terms. rewards.manage only, with a written reason. Cash that
-- was already paid comes off the next payout (payout_candidates); credit
-- that was already spent comes off the next credit rewards.
create function public.reward_reverse(p_earning uuid, p_reason text, p_note text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  e      public.reward_earnings;
  v_used integer := 0;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('rewards.manage', null) then
    raise exception 'Only a superadmin can take a reward back' using errcode = 'insufficient_privilege';
  end if;
  if p_reason not in ('error', 'fraud') or length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception 'Pick a reason and write what happened' using errcode = 'invalid_parameter_value';
  end if;
  select * into e from public.reward_earnings where id = p_earning for update;
  if not found or e.status = 'reversed' then
    raise exception 'This reward cannot be taken back' using errcode = 'no_data_found';
  end if;
  -- In a payout that is on its way: hold that payout first.
  if e.status = 'payable' and e.payout_id is not null then
    raise exception 'This reward is in a payout: hold the payout first' using errcode = 'check_violation';
  end if;
  update public.reward_earnings
     set status = 'reversed', reversed_at = now(), reversal_reason = p_reason,
         reversal_note = left(btrim(p_note), 1000), reversed_by = (select auth.uid())
   where id = p_earning;
  if e.credit_id is not null then
    v_used := private.referral_void_credit(e.credit_id);
    update public.referrers set credit_owed_cents = credit_owed_cents + v_used where id = e.referrer_id;
  end if;
  return jsonb_build_object('credit_used_cents', v_used);
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Cash or credit, reward by reward
-- ---------------------------------------------------------------------

-- us_person: false once a partner said they are not a U.S. person. They get
-- credit for every reward. A signed W-9 sets it to true.
alter table public.referrers add column us_person boolean;
update public.referrers f set us_person = true where f.type = 'partner' and private.referrer_has_w9(f.id);

-- The company that holds a partner's credit; made when needed (their own
-- company if they have one, else a lead company named after them).
create function private.partner_credit_org(p_referrer uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref public.referrers;
  v_org uuid := private.referrer_credit_org(p_referrer);
begin
  if v_org is not null then return v_org; end if;
  select * into v_ref from public.referrers where id = p_referrer for update;
  if v_ref.user_id is null then return null; end if; -- no account yet
  select m.org_id into v_org from public.org_members m
   where m.user_id = v_ref.user_id and m.role = 'owner' and m.status = 'active'
   order by m.created_at limit 1;
  if v_org is null then
    insert into public.organizations (name, status)
    values (left(coalesce(v_ref.brand_name, (select u.email from auth.users u where u.id = v_ref.user_id), 'Partner'), 200), 'lead')
    returning id into v_org;
    insert into public.org_members (org_id, user_id, role) values (v_org, v_ref.user_id, 'owner');
  end if;
  update public.referrers set credit_org_id = v_org where id = p_referrer;
  return v_org;
end;
$$;

-- Turns one reward into credit: first settles any credit the referrer owes,
-- then adds the rest (plus the rule's credit bonus). False: no company can
-- hold the credit yet, so the reward keeps waiting.
create function private.reward_to_credit(p_earning uuid) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  e        record;
  v_org    uuid;
  v_total  integer;
  v_offset integer;
  v_credit uuid;
begin
  select x.id, x.amount_cents, x.referrer_id, f.type, f.credit_owed_cents, rr.credit_bonus_percent into e
    from public.reward_earnings x join public.referrers f on f.id = x.referrer_id
    join public.reward_rules rr on rr.id = x.rule_id
   where x.id = p_earning and x.status in ('pending', 'payable') and x.payout_id is null
   for update of x, f;
  if not found then return false; end if;
  v_org := private.partner_credit_org(e.referrer_id);
  if v_org is null then return false; end if;
  v_total  := e.amount_cents + round(e.amount_cents * coalesce(e.credit_bonus_percent, 0) / 100.0)::integer;
  v_offset := least(v_total, e.credit_owed_cents);
  if v_offset > 0 then
    update public.referrers set credit_owed_cents = credit_owed_cents - v_offset where id = e.referrer_id;
  end if;
  if v_total > v_offset then
    -- Earned after the program ended, or after MioDio closed the account:
    -- this credit gets its own 60-day notice.
    insert into public.credits (org_id, kind, amount_cents, notice_cause)
    values (v_org, 'referral', v_total - v_offset, case
      when exists (select 1 from private.account_closings a
                    where a.referrer_id = e.referrer_id and a.credit_result = 'notice') then 'account_closed'
      when not private.program_running(e.type) then 'program_end' end)
    returning id into v_credit;
  end if;
  update public.reward_earnings
     set status = 'paid', form = 'credit', credit_id = v_credit, credit_cents = nullif(v_total - v_offset, 0),
         offset_cents = v_offset, paid_at = now()
   where id = p_earning;
  return true;
end;
$$;
revoke all on function private.partner_credit_org(uuid), private.reward_to_credit(uuid)
  from public, anon, authenticated, service_role;

-- The partner picks cash or credit for ONE reward, until it is paid out or
-- added as credit. Cash needs a W-9 on file. Credit for a reward whose hold
-- is over is added at once, and is final.
create function public.partner_choose_reward(p_earning uuid, p_form text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref uuid := (select private.my_partner_id());
  e     public.reward_earnings;
begin
  perform private.referral_not_viewing();
  if v_ref is null then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_form is null or p_form not in ('credit', 'cash') then
    raise exception 'Unknown choice' using errcode = 'invalid_parameter_value';
  end if;
  select * into e from public.reward_earnings where id = p_earning and referrer_id = v_ref for update;
  if not found or e.status not in ('pending', 'payable') or e.payout_id is not null then
    raise exception 'This reward can no longer be changed' using errcode = 'no_data_found';
  end if;
  if p_form = 'cash' and not private.referrer_has_w9(v_ref) then
    raise exception 'Cash needs a signed W-9 on file' using errcode = 'check_violation';
  end if;
  update public.reward_earnings set chosen_form = p_form where id = p_earning;
  if p_form = 'credit' and e.status = 'payable' then
    perform private.reward_to_credit(p_earning);
    return 'credited';
  end if;
  return 'saved';
end;
$$;

-- The partner says they are not a U.S. person: credit only from now on.
-- (Becoming a U.S. person again happens by signing a W-9.) Cash that was
-- waiting for a W-9 becomes credit, because it can never be paid as cash.
create function public.partner_not_us_person() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref   uuid := (select private.my_partner_id());
  v_count integer := 0;
  e       record;
begin
  perform private.referral_not_viewing();
  if v_ref is null then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if private.referrer_has_w9(v_ref) then
    raise exception 'A W-9 is on file' using errcode = 'check_violation';
  end if;
  update public.referrers set us_person = false where id = v_ref;
  for e in select id from public.reward_earnings where referrer_id = v_ref and status = 'payable' and payout_id is null loop
    if private.reward_to_credit(e.id) then v_count := v_count + 1; end if;
  end loop;
  return v_count;
end;
$$;

-- How a partner's cash is sent: standard or instant. Cash settings need the
-- W-9 too.
create function public.partner_set_payout_method(p_method text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref uuid := (select private.my_partner_id());
begin
  perform private.referral_not_viewing();
  if v_ref is null or not private.referrer_has_w9(v_ref) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_method is null or p_method not in ('standard', 'instant') then
    raise exception 'Unknown choice' using errcode = 'invalid_parameter_value';
  end if;
  update public.referrers set payout_method = p_method where id = v_ref;
end;
$$;

-- The account-wide switch (and every cash choice for customers) is gone. A
-- partner who had it on credit keeps that choice for the rewards they
-- already have; new rewards start with no choice (cash).
drop function public.referral_set_payout_choice(uuid, text, text);
update public.reward_earnings e set chosen_form = 'credit'
  from public.referrers f
 where f.id = e.referrer_id and f.type = 'partner' and f.reward_form = 'credit' and e.status = 'pending';
update public.referrers set reward_form = 'cash' where type = 'partner' and reward_form = 'credit';

-- The monthly statement's facts: reward_form now says what the person can
-- get at all (credit only, or cash), for the "sign your W-9" line.
create or replace function private.referrer_form(p_referrer uuid) returns text
language sql stable security definer set search_path = ''
as $$ select case when f.type = 'client' or f.us_person is false then 'credit' else 'cash' end
        from public.referrers f where f.id = p_referrer $$;
revoke all on function private.referrer_form(uuid) from public, anon, authenticated, service_role;
create or replace function public.referrer_statement(p_referrer uuid, p_from timestamptz, p_to timestamptz, p_month date) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'earned_cents', coalesce((select sum(amount_cents) from public.reward_earnings
                               where referrer_id = p_referrer and created_at >= p_from and created_at < p_to and status <> 'reversed'), 0),
    'credited_cents', coalesce((select sum(credit_cents) from public.reward_earnings
                               where referrer_id = p_referrer and form = 'credit' and paid_at >= p_from and paid_at < p_to), 0),
    'cash_paid_cents', coalesce((select sum(net_cents) from public.payouts
                               where referrer_id = p_referrer and status = 'paid' and paid_at >= p_from and paid_at < p_to), 0),
    'pending_cents', coalesce((select sum(amount_cents) from public.reward_earnings
                               where referrer_id = p_referrer and status = 'pending'), 0),
    'payable_cents', coalesce((select sum(amount_cents) from public.reward_earnings
                               where referrer_id = p_referrer and status = 'payable' and payout_id is null), 0),
    'payout_cents', (select net_cents from public.payouts
                      where referrer_id = p_referrer and run_month = p_month and status not in ('failed', 'cancelled')),
    'payout_status', (select status from public.payouts
                      where referrer_id = p_referrer and run_month = p_month and status not in ('failed', 'cancelled')),
    'reward_form', private.referrer_form(p_referrer),
    'w9_on_file', private.referrer_has_w9(p_referrer))
$$;

-- Only partners sign a W-9 now, and signing one says "I am a U.S. person".
create function private.referrer_tax_forms_partner() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.referrers f where f.id = new.referrer_id and f.type = 'partner') then
    raise exception 'Customer rewards are credit only: no tax form is needed' using errcode = 'check_violation';
  end if;
  update public.referrers set us_person = true where id = new.referrer_id;
  return new;
end;
$$;
create trigger referrer_tax_forms_partner before insert on public.referrer_tax_forms
  for each row execute function private.referrer_tax_forms_partner();
revoke all on function private.referrer_tax_forms_partner() from public, anon, authenticated, service_role;

-- The daily job. A reward whose hold is over becomes:
--   * credit: every customer reward, a partner's reward they picked credit
--     for, and every reward of a partner who is not a U.S. person;
--   * payable cash: every other partner reward. It waits for the monthly
--     payout, and for the W-9 if there is none yet.
-- Still waiting: a referral held for review, and a sale with an open dispute.
create or replace function public.referral_release_rewards() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  e          record;
  v_credited integer := 0;
  v_payable  integer := 0;
  v_ended    integer := 0;
begin
  for e in
    select x.id, (f.type = 'client' or f.us_person is false or x.chosen_form = 'credit') as as_credit
      from public.reward_earnings x
      join public.referrals r on r.id = x.referral_id and r.status <> 'held'
      join public.referrers f on f.id = x.referrer_id
     where x.status = 'pending' and x.payable_at <= now()
       -- The newest entry of each dispute says how it stands.
       and not exists (
         select 1 from (select distinct on (p.stripe_dispute_id) p.status from public.payments p
                         where p.invoice_id = x.invoice_id and p.kind = 'dispute'
                         order by p.stripe_dispute_id, p.created_at desc) d
          where d.status = 'open')
     order by x.payable_at
     for update of x skip locked
  loop
    if e.as_credit and private.reward_to_credit(e.id) then
      v_credited := v_credited + 1;
    else
      update public.reward_earnings set status = 'payable', form = case when e.as_credit then 'credit' else 'cash' end
       where id = e.id;
      v_payable := v_payable + 1;
    end if;
  end loop;

  with gone as (
    update public.referrals r set status = 'ended', ended_at = now()
     where r.status = 'reserved' and r.reserved_until <= now()
       and not exists (select 1 from public.invoices i where i.org_id = r.org_id and i.status = 'paid')
    returning 1)
  select count(*) into v_ended from gone;

  return jsonb_build_object('credited', v_credited, 'payable', v_payable, 'ended', v_ended);
end;
$$;

-- Only partners are ever paid cash, whatever the payout code asks for.
create function private.payouts_partner_only() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.referrers f where f.id = new.referrer_id and f.type = 'partner' and f.us_person) then
    raise exception 'Cash goes only to U.S. partners' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger payouts_partner_only before insert on public.payouts
  for each row execute function private.payouts_partner_only();
revoke all on function private.payouts_partner_only() from public, anon, authenticated, service_role;

-- A partner's own program now says whether the current terms are accepted
-- and whether they are a U.S. person.
create or replace function public.partner_my_program() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ref public.referrers;
begin
  select * into v_ref from public.referrers where id = (select private.my_partner_id());
  if not found then return null; end if;
  return jsonb_build_object(
    'referrer_id', v_ref.id, 'status', v_ref.status, 'brand_name', v_ref.brand_name,
    'code', (select c.code from public.referral_codes c where c.referrer_id = v_ref.id and c.is_primary),
    'clicks', (select count(*) from public.referral_clicks k where k.referrer_id = v_ref.id),
    'payout_method', v_ref.payout_method, 'recipient_status', v_ref.recipient_status,
    'terms_version', v_ref.terms_version, 'accepted', private.referrer_accepted(v_ref.id),
    'running', private.program_running('partner'), 'us_person', v_ref.us_person, 'w9_on_file', private.referrer_has_w9(v_ref.id),
    'tin_last4', (select t.tin_last4 from public.referrer_tax_forms t where t.referrer_id = v_ref.id and t.status = 'active'));
end;
$$;

-- The partner's rewards, now with the choice made for each and whether it
-- can still be changed.
drop function public.partner_my_rewards();
create function public.partner_my_rewards()
returns table (id uuid, first_name text, offer_name text, amount_cents integer, credit_cents integer,
               status text, form text, payable_at timestamptz, created_at timestamptz, chosen_form text, can_choose boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ref uuid := (select private.my_partner_id());
begin
  if v_ref is null then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select e.id, r.first_name, o.name, e.amount_cents, e.credit_cents, e.status, e.form, e.payable_at, e.created_at,
           e.chosen_form, e.status in ('pending', 'payable') and e.payout_id is null and f.us_person is distinct from false
      from public.reward_earnings e
      join public.referrers f on f.id = e.referrer_id
      join public.referrals r on r.id = e.referral_id
      left join public.offers o on o.id = e.offer_id
     where e.referrer_id = v_ref
     order by e.created_at desc
     limit 200;
end;
$$;

-- A customer sees a first name and a status, never what the other customer
-- bought (Referral Terms 9). offer_name stays in the answer, always empty,
-- so the page that is live today keeps working.
create or replace function public.referral_my_rewards(p_org uuid)
returns table (id uuid, first_name text, offer_name text, amount_cents integer, credit_cents integer,
               status text, payable_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.has_permission('referrals.share', p_org) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select e.id, r.first_name, null::text, e.amount_cents, e.credit_cents, e.status, e.payable_at, e.created_at
      from public.reward_earnings e
      join public.referrers f on f.id = e.referrer_id and f.org_id = p_org
      join public.referrals r on r.id = e.referral_id
     order by e.created_at desc
     limit 200;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Amounts never change for a referral already made
-- ---------------------------------------------------------------------

-- A referral keeps the rule it was made with. This replaces the "move
-- existing referrals" option of reward_change: asking for it now fails.
create function private.referrals_rule_locked() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'A reward change applies only to new referrals' using errcode = 'check_violation';
end;
$$;
create trigger referrals_rule_locked before update of rule_id on public.referrals
  for each row when (old.rule_id is distinct from new.rule_id)
  execute function private.referrals_rule_locked();
revoke all on function private.referrals_rule_locked() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7. Who may call which function
-- ---------------------------------------------------------------------
revoke all on function
  public.referral_accept_terms(uuid, text, text), public.partner_accept_terms(text, text),
  public.partner_apply(text, text, text, text, text, text),
  public.partner_apply_public(text, text, text, text, text, text, text, inet),
  public.referral_attribute_new_lead(uuid, uuid, jsonb), public.reward_reverse(uuid, text, text),
  public.partner_choose_reward(uuid, text), public.partner_not_us_person(), public.partner_set_payout_method(text),
  public.partner_my_rewards()
  from public, anon, authenticated, service_role;
grant execute on function
  public.referral_accept_terms(uuid, text, text), public.partner_accept_terms(text, text),
  public.partner_apply(text, text, text, text, text, text), public.reward_reverse(uuid, text, text),
  public.partner_choose_reward(uuid, text), public.partner_not_us_person(), public.partner_set_payout_method(text),
  public.partner_my_rewards()
  to authenticated;
grant execute on function
  public.partner_apply_public(text, text, text, text, text, text, text, inet),
  public.referral_attribute_new_lead(uuid, uuid, jsonb)
  to service_role;
