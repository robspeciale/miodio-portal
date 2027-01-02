-- Custom referral codes, for partners and for customers who refer others
-- (Rob, January 2, 2027).
--
--   1. A code can be used again by someone else 90 days after its owner drops
--      it or leaves the program. From then on new referrals made with it,
--      through old links too, count for the new owner. Referrals made before
--      stay with the old owner. Until someone takes it, a code a referrer
--      dropped keeps working for them.
--   2. Codes that could mislead people ("miodio", "admin") or are rude are
--      refused.
--   3. A code can be changed 3 times in 30 days, and each change needs the
--      notice about point 1 (private.referral_code_notice) accepted. The words,
--      the person, the time and the address are saved.
--   4. referral_check_code: what the screen shows while someone types
--      (available, taken, not allowed), with free codes that are close to it.
--   5. partner_my_referrals also says how much is on hold, payable and paid,
--      for the "Your referrals" table.
-- Older codes of the same referrer keep working, as before.

-- ---------------------------------------------------------------------
-- 1. When a code is free for someone else
-- ---------------------------------------------------------------------
-- The day others may take the code. Null: not free (in use, or dropped before
-- this rule and its notice existed).
alter table public.referral_codes add column free_from timestamptz;

create function private.referral_code_wait() returns interval
language sql immutable set search_path = '' as $$ select interval '90 days' $$;

-- A dropped code starts its wait. A code in use again is not free.
create function private.referral_code_dropped() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.is_primary then
    new.free_from := null;
  elsif old.is_primary then
    new.free_from := now() + private.referral_code_wait();
  end if;
  return new;
end;
$$;
create trigger dropped before update of is_primary on public.referral_codes
  for each row execute function private.referral_code_dropped();

-- Leaving the program starts the wait for all their codes. Coming back keeps
-- the code they had, or makes a new one if someone took it. (A customer's new
-- code is made by referral_my_program.)
create function private.referrer_codes_on_status() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'removed' then
    update public.referral_codes set free_from = now() + private.referral_code_wait()
     where referrer_id = new.id and free_from is null;
  elsif old.status = 'removed' then
    update public.referral_codes set free_from = null where referrer_id = new.id and is_primary;
    if not found and new.type = 'partner' then
      perform private.referral_new_code(new.id, new.brand_name);
    end if;
  end if;
  return null;
end;
$$;
create trigger codes_on_status after update of status on public.referrers
  for each row when (old.status is distinct from new.status) execute function private.referrer_codes_on_status();

-- Codes whose owner's records were deleted, until their wait is over. Only the
-- code text and the day: no name, no link to a person.
create table private.deleted_codes (
  code      text primary key check (code = lower(code)),
  free_from timestamptz not null
);
alter table private.deleted_codes enable row level security;   -- no policies: only the functions below
revoke all on private.deleted_codes from public, anon, authenticated, service_role;

create function private.referral_code_deleted() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from private.deleted_codes where free_from <= now();   -- waits that are over
  if old.free_from is null or old.free_from > now() then
    insert into private.deleted_codes (code, free_from)
    values (lower(old.code), coalesce(old.free_from, now() + private.referral_code_wait()))
    on conflict (code) do update set free_from = excluded.free_from;
  end if;
  return null;
end;
$$;
create trigger deleted after delete on public.referral_codes
  for each row execute function private.referral_code_deleted();

-- A deleted code cannot come back during its wait, whoever adds it. This runs
-- AFTER the insert on purpose: if the old code is being deleted at the same
-- moment, the insert waits for that first, and then sees it in the list.
create function private.referral_code_not_waiting() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from private.deleted_codes d where d.code = lower(new.code) and d.free_from > now()) then
    raise exception 'This code is not free yet' using errcode = 'unique_violation';
  end if;
  return null;
end;
$$;
create trigger not_waiting after insert or update of code on public.referral_codes
  for each row execute function private.referral_code_not_waiting();

-- Is this code in use, or still in its wait?
create function private.referral_code_taken(p_code text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.referral_codes c
                  where lower(c.code) = lower(p_code) and (c.free_from is null or c.free_from > now()))
      or exists (select 1 from private.deleted_codes d where d.code = lower(p_code) and d.free_from > now())
$$;

-- ---------------------------------------------------------------------
-- 2. Codes that are not allowed
-- ---------------------------------------------------------------------
-- Simple look-alikes are read as letters first (m1odio, adm1n). Words that
-- also appear inside normal words ("ass" in "class") count only when they
-- stand alone between - or _, so a real business name is not refused.
create function private.referral_code_blocked(p_code text) returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  v_plain  text := translate(lower(p_code), '013457', 'oieast');
  v_joined text := regexp_replace(v_plain, '[-_]', '', 'g');
  v_parts  text[] := regexp_split_to_array(v_plain, '[-_]+');
begin
  return v_joined ~ '(miodio|fuck|shit|cunt|bitch|nigger|nigga|faggot|whore|porn|asshole|wank)'
      -- pretends to be MioDio, or to be part of the site
      or v_joined in ('admin', 'administrator', 'support', 'staff', 'official', 'help', 'helpdesk', 'billing', 'security',
                      'system', 'root', 'team', 'sales', 'legal', 'owner', 'moderator', 'payment', 'payments', 'refund',
                      'refunds', 'account', 'accounts', 'portal', 'customerservice', 'customersupport', 'null', 'undefined')
      or v_parts && array['admin', 'administrator', 'official', 'moderator']
      -- rude on its own
      or v_parts && array['ass', 'arse', 'dick', 'cock', 'pussy', 'tits', 'cum', 'slut', 'rape', 'rapist', 'nazi', 'fag',
                          'retard', 'penis', 'vagina', 'sex', 'xxx', 'bastard'];
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Saving a code, at most 3 changes in 30 days
-- ---------------------------------------------------------------------
-- One row for each change: it counts the changes, and it is the proof that
-- the person accepted the notice. Goes when the referrer's records go.
create table private.referral_code_changes (
  id          bigint generated always as identity primary key,
  referrer_id uuid not null references public.referrers (id) on delete cascade,
  changed_at  timestamptz not null default now(),
  old_code    text,              -- the code they dropped
  code        text not null,     -- the code they chose
  notice_text text not null,     -- the exact words they accepted
  user_id     uuid references auth.users (id) on delete set null,
  ip          inet,
  ip_source   text,
  user_agent  text check (length(user_agent) <= 400)
);
create index referral_code_changes_user on private.referral_code_changes (user_id);
create index referral_code_changes_referrer on private.referral_code_changes (referrer_id, changed_at);
alter table private.referral_code_changes enable row level security;
revoke all on private.referral_code_changes from public, anon, authenticated, service_role;

-- The one way both programs save a chosen code. The callers below check who
-- is asking. p_notice is the notice that was on the screen, ticked.
-- Answers 'ok' | 'taken' | 'blocked' | 'limit'.
create function private.referral_save_code(p_referrer uuid, p_code text, p_notice text, p_user_agent text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_row  public.referral_codes;
  v_old  text;
  v_addr record;
begin
  if p_code is null or p_code !~ '^[A-Za-z0-9_-]{3,32}$' then
    raise exception 'A code is 3 to 32 letters, digits, - or _' using errcode = 'invalid_parameter_value';
  end if;
  if p_notice is distinct from private.referral_code_notice() then
    raise exception 'Accept the current notice first' using errcode = 'invalid_parameter_value';
  end if;
  -- One change at a time for this referrer, so two quick saves count as two.
  perform 1 from public.referrers where id = p_referrer for update;
  select c.code into v_old from public.referral_codes c where c.referrer_id = p_referrer and c.is_primary;
  if v_old = p_code then return 'ok'; end if;   -- nothing changes

  -- The lock waits for anyone else who is taking this code right now.
  select * into v_row from public.referral_codes where lower(code) = lower(p_code) for update;
  if v_row.referrer_id is distinct from p_referrer then
    if private.referral_code_blocked(p_code) then return 'blocked'; end if;
    if private.referral_code_taken(p_code) then return 'taken'; end if;
  end if;
  if (select count(*) from private.referral_code_changes
       where referrer_id = p_referrer and changed_at > now() - interval '30 days') >= 3 then
    return 'limit';
  end if;

  update public.referral_codes set is_primary = false where referrer_id = p_referrer and is_primary;
  if v_row.id is not null then
    -- One of their own earlier codes, or a free one: it moves to them. Visits
    -- and referrals made before keep their own referrer.
    update public.referral_codes set referrer_id = p_referrer, code = p_code, is_primary = true where id = v_row.id;
  else
    insert into public.referral_codes (referrer_id, code) values (p_referrer, p_code);
  end if;
  select * into v_addr from private.client_address();
  insert into private.referral_code_changes (referrer_id, old_code, code, notice_text, user_id, ip, ip_source, user_agent)
  values (p_referrer, v_old, p_code, p_notice, (select auth.uid()), v_addr.ip, v_addr.source, left(p_user_agent, 400));
  return 'ok';
exception when unique_violation then
  return 'taken';   -- someone else saved it a moment earlier
end;
$$;

-- Both doors: only an active referrer may change a code.
drop function public.referral_rename_code(uuid, text);
create function public.referral_rename_code(p_org uuid, p_code text, p_notice text default null, p_user_agent text default null) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref uuid;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('referrals.share', p_org) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select id into v_ref from public.referrers where org_id = p_org and type = 'client' and status = 'active';
  if v_ref is null then
    raise exception 'No referral program yet' using errcode = 'no_data_found';
  end if;
  return private.referral_save_code(v_ref, p_code, p_notice, p_user_agent);
end;
$$;

drop function public.partner_rename_code(text);
create function public.partner_rename_code(p_code text, p_notice text default null, p_user_agent text default null) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref uuid := (select private.my_partner_id());
begin
  perform private.referral_not_viewing();
  if v_ref is null or not exists (select 1 from public.referrers where id = v_ref and status = 'active') then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return private.referral_save_code(v_ref, p_code, p_notice, p_user_agent);
end;
$$;

-- The first code of a new partner comes from their brand name. A name that is
-- not new or not allowed gets a random code instead: a free code of someone
-- else is only ever taken by choice.
create or replace function private.referral_new_code(p_referrer uuid, p_brand text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_code text := left(btrim(regexp_replace(lower(coalesce(p_brand, '')), '[^a-z0-9]+', '-', 'g'), '-'), 32);
begin
  if length(v_code) < 3 or private.referral_code_blocked(v_code) then
    v_code := substr(md5(gen_random_uuid()::text), 1, 8);
  end if;
  loop
    begin
      insert into public.referral_codes (referrer_id, code) values (p_referrer, v_code);
      return v_code;
    exception when unique_violation then
      v_code := substr(md5(gen_random_uuid()::text), 1, 8);   -- taken: draw a random one
    end;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. The check while someone types
-- ---------------------------------------------------------------------
-- p_org: the company, for a customer; null for the signed-in partner.
-- Answers {"state", "suggestions", "left", "next_at", "notice"}:
--   state        current | yours | available | taken | blocked | invalid
--   suggestions  up to 3 free codes close to a taken one
--   left         how many changes are left now
--   next_at      when the next change opens, if none is left
--   notice       the words to accept before saving
-- It never says who uses a code.
create function public.referral_check_code(p_code text, p_org uuid default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ref   uuid;
  v_own   public.referral_codes;
  v_state text;
  v_base  text;
  v_free  text[] := '{}';
  v_times timestamptz[];
begin
  if p_org is null then
    v_ref := private.my_partner_id();
  elsif private.has_permission('referrals.share', p_org) then
    select id into v_ref from public.referrers where org_id = p_org and type = 'client';
  end if;
  if v_ref is null then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;

  select * into v_own from public.referral_codes where referrer_id = v_ref and lower(code) = lower(p_code);
  v_state := case
    when p_code is null or p_code !~ '^[A-Za-z0-9_-]{3,32}$' then 'invalid'
    when v_own.is_primary and v_own.code = p_code then 'current'
    when v_own.id is not null then 'yours'
    when private.referral_code_blocked(p_code) then 'blocked'
    when private.referral_code_taken(p_code) then 'taken'
    else 'available' end;

  if v_state = 'taken' then
    v_base := btrim(left(p_code, 25), '-_');
    select coalesce(array_agg(x.code order by x.n), '{}') into v_free from (
      select c.code, c.n
        from unnest(array[v_base || '-hq', 'get-' || v_base, v_base || '-online', v_base || '-pro', 'my-' || v_base]
                    || array(select v_base || '-' || g from generate_series(2, 30) g)) with ordinality as c (code, n)
       where c.code ~ '^[A-Za-z0-9_-]{3,32}$'
         and not private.referral_code_taken(c.code) and not private.referral_code_blocked(c.code)
       order by c.n limit 3) x;
  end if;

  select array_agg(h.changed_at order by h.changed_at) into v_times
    from private.referral_code_changes h
   where h.referrer_id = v_ref and h.changed_at > now() - interval '30 days';
  return jsonb_build_object('state', v_state, 'suggestions', to_jsonb(v_free),
    'left', greatest(3 - coalesce(cardinality(v_times), 0), 0),
    'next_at', case when cardinality(v_times) >= 3 then v_times[cardinality(v_times) - 2] + interval '30 days' end,
    'notice', private.referral_code_notice());
end;
$$;

-- ---------------------------------------------------------------------
-- 5. The partner's referrals, with the state of their rewards
-- ---------------------------------------------------------------------
-- Same facts about the referred person as before (first name, city, status,
-- what they bought). Rewards taken back are not counted.
drop function public.partner_my_referrals();
create function public.partner_my_referrals()
returns table (id uuid, first_name text, city text, status text, joined_at timestamptz, reserved_until timestamptz,
               bought text[], on_hold_cents bigint, payable_cents bigint, paid_cents bigint)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ref uuid := (select private.my_partner_id());
begin
  if v_ref is null then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select r.id, r.first_name, left(nullif(btrim(o.billing_address ->> 'city'), ''), 80),
           case when r.status = 'ended' then 'ended'
                when r.status = 'reserved' then 'registered'
                when r.status = 'held' then 'review'
                when o.status in ('client', 'past') then 'client'
                else 'joined' end,
           r.created_at, case when r.status = 'reserved' then r.reserved_until end,
           coalesce((select array_agg(distinct f.name order by f.name)
                       from public.invoices i
                       join public.invoice_items ii on ii.invoice_id = i.id and not ii.is_expense
                       join public.offers f on f.id = ii.offer_id
                      where i.org_id = r.org_id and i.status = 'paid' and i.paid_at >= r.created_at), '{}'::text[]),
           coalesce(m.on_hold, 0)::bigint, coalesce(m.payable, 0)::bigint, coalesce(m.paid, 0)::bigint
      from public.referrals r
      join public.organizations o on o.id = r.org_id
      left join lateral (
        select sum(coalesce(e.credit_cents, e.amount_cents)) filter (where e.status = 'pending') as on_hold,
               sum(coalesce(e.credit_cents, e.amount_cents)) filter (where e.status = 'payable') as payable,
               sum(coalesce(e.credit_cents, e.amount_cents)) filter (where e.status = 'paid') as paid
          from public.reward_earnings e where e.referral_id = r.id) m on true
     where r.referrer_id = v_ref
     order by r.created_at desc;
end;
$$;

-- ---------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------
revoke all on function
  private.referral_code_wait(), private.referral_code_dropped(), private.referrer_codes_on_status(),
  private.referral_code_deleted(), private.referral_code_not_waiting(), private.referral_code_taken(text),
  private.referral_code_blocked(text), private.referral_save_code(uuid, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.referral_check_code(text, uuid), public.partner_my_referrals(),
  public.referral_rename_code(uuid, text, text, text), public.partner_rename_code(text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.referral_check_code(text, uuid), public.partner_my_referrals(),
  public.referral_rename_code(uuid, text, text, text), public.partner_rename_code(text, text, text) to authenticated;
