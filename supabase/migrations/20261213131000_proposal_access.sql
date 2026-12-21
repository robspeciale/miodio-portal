-- =====================================================================
-- Proposals, step 2: opening a proposal link with an emailed code.
--
-- The client opens https://pay.miodiollc.com/o/<code>. Before anything
-- about the proposal shows, the portal emails a 6-digit code to the signer
-- named on the proposal; typing it opens an 8-hour session in that browser
-- (an httpOnly cookie holding a random token). Same order as miodio-sign:
-- the code first, then the proposal.
--
-- What this file adds:
--   1. proposal_codes     the one code waiting for each proposal (its hash,
--                         10 minutes to use it, at most 5 tries).
--   2. proposal_sessions  open browser sessions (token hash, 8 hours).
--   3. proposal_events    the trail: link opened, code sent, wrong code,
--                         code accepted, with time, IP address and device.
--                         Printed later on the signing certificate (step 4).
--                         Never edited.
--   4. Server functions (the server's secret key only) that do each step
--      and refuse a proposal that is not sent, is past its expiry, or whose
--      link is unknown. A proposal can have at most 5 codes sent per hour.
--
-- Nothing here is reachable from a browser: there are no browser rights on
-- these tables, and the functions are granted to service_role only.
-- Numbering: this worker's range is 20261213130000 to 20261213139900.
-- =====================================================================

create table public.proposal_codes (
  quote_id   uuid primary key references public.quotes (id) on delete cascade,
  code_hash  text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  attempts   integer not null default 0 check (attempts >= 0),
  expires_at timestamptz not null,
  sent_at    timestamptz not null default now()
);

create table public.proposal_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  quote_id   uuid not null references public.quotes (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index proposal_sessions_quote_idx on public.proposal_sessions (quote_id);

create table public.proposal_events (
  id         bigint generated always as identity primary key,
  quote_id   uuid not null references public.quotes (id) on delete cascade,
  org_id     uuid not null references public.organizations (id) on delete cascade,
  event      text not null check (event in ('opened', 'code_sent', 'code_failed', 'code_verified')),
  at         timestamptz not null default now(),
  ip         inet,
  user_agent text check (length(user_agent) <= 500)
);
create index proposal_events_quote_idx on public.proposal_events (quote_id, at);

-- The trail is never edited (only a whole proposal's removal takes it).
create function private.proposal_events_never_edited() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'The proposal trail is never edited' using errcode = 'insufficient_privilege';
end;
$$;
create trigger proposal_events_never_edited before update on public.proposal_events
  for each row execute function private.proposal_events_never_edited();

-- Rights: none for browsers. The server's key reads the trail (for the
-- team's screens and the certificate); every write goes through the
-- functions below.
do $$
declare t text;
begin
  foreach t in array array['proposal_codes', 'proposal_sessions', 'proposal_events']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    -- The two safety locks every table carries.
    execute format($f$
      create policy "%1$s: staff need two-factor" on public.%1$I as restrictive for all to authenticated
        using (not (select private.is_staff()) or (select private.is_aal2()))
        with check (not (select private.is_staff()) or (select private.is_aal2()))$f$, t);
    execute format($f$create policy "%1$s: read-only while viewing as (insert)" on public.%1$I
      as restrictive for insert to authenticated with check ((select private.viewing_org()) is null)$f$, t);
    execute format($f$create policy "%1$s: read-only while viewing as (update)" on public.%1$I
      as restrictive for update to authenticated using ((select private.viewing_org()) is null)$f$, t);
    execute format($f$create policy "%1$s: read-only while viewing as (delete)" on public.%1$I
      as restrictive for delete to authenticated using ((select private.viewing_org()) is null)$f$, t);
  end loop;
end $$;
grant select on public.proposal_events to service_role;

-- Hashes and a person's device never go into the audit log's copies.
insert into private.audit_redacted_columns (table_name, column_name) values
  ('proposal_codes', 'code_hash'),
  ('proposal_sessions', 'token_hash'),
  ('proposal_events', 'user_agent');

-- ---------------------------------------------------------------------
-- The open proposal for a link, or nothing: the link must be known, the
-- quote sent, and its expiry date not passed.
-- ---------------------------------------------------------------------
create function private.open_proposal(p_link_hash text) returns public.quotes
language sql stable security definer set search_path = ''
as $$
  select q.* from public.proposal_links l join public.quotes q on q.id = l.quote_id
   where l.code_hash = p_link_hash and q.status = 'sent'
     and (q.valid_until is null or q.valid_until >= current_date)
$$;

-- What the code page needs: the proposal's id, its number and the signer's
-- email (the page shows it masked). Records that the link was opened.
create function public.proposal_open(p_link_hash text, p_ip inet, p_user_agent text)
returns table (quote_id uuid, proposal_number bigint, signer_email text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_quote public.quotes;
begin
  v_quote := private.open_proposal(p_link_hash);
  if v_quote.id is null then
    return;
  end if;
  insert into public.proposal_events (quote_id, org_id, event, ip, user_agent)
    values (v_quote.id, v_quote.org_id, 'opened', p_ip, left(p_user_agent, 500));
  return query select v_quote.id, v_quote.proposal_number, v_quote.signer_email;
end;
$$;

-- Stores a new code (replacing any earlier one) and returns where to send
-- it. The server makes the code and emails it; only its hash is kept.
-- At most 5 codes per proposal per hour.
create function public.proposal_code_new(p_link_hash text, p_code_hash text, p_ip inet, p_user_agent text)
returns table (quote_id uuid, proposal_number bigint, signer_email text, signer_name text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_quote public.quotes;
begin
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Bad code' using errcode = 'invalid_parameter_value';
  end if;
  v_quote := private.open_proposal(p_link_hash);
  if v_quote.id is null then
    raise exception 'This proposal is not available' using errcode = 'no_data_found';
  end if;
  if (select count(*) from public.proposal_events e
       where e.quote_id = v_quote.id and e.event = 'code_sent' and e.at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many codes: try again later' using errcode = 'check_violation';
  end if;
  insert into public.proposal_codes as c (quote_id, code_hash, attempts, expires_at, sent_at)
    values (v_quote.id, p_code_hash, 0, now() + interval '10 minutes', now())
    on conflict (quote_id) do update
      set code_hash = excluded.code_hash, attempts = 0, expires_at = excluded.expires_at, sent_at = excluded.sent_at;
  insert into public.proposal_events (quote_id, org_id, event, ip, user_agent)
    values (v_quote.id, v_quote.org_id, 'code_sent', p_ip, left(p_user_agent, 500));
  return query select v_quote.id, v_quote.proposal_number, v_quote.signer_email, v_quote.signer_name;
end;
$$;

-- Checks a typed code. Right (and in time, within 5 tries): the code is
-- used up and a session opens for 8 hours under the given token hash.
-- Returns 'ok', 'wrong', 'expired' (ask for a new code) or 'unavailable'.
create function public.proposal_code_check(
  p_link_hash text, p_code_hash text, p_token_hash text, p_ip inet, p_user_agent text
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes;
  v_code  public.proposal_codes;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Bad token' using errcode = 'invalid_parameter_value';
  end if;
  v_quote := private.open_proposal(p_link_hash);
  if v_quote.id is null then
    return 'unavailable';
  end if;
  select * into v_code from public.proposal_codes where quote_id = v_quote.id for update;
  if not found or v_code.expires_at < now() or v_code.attempts >= 5 then
    return 'expired';
  end if;
  if p_code_hash is distinct from v_code.code_hash then
    update public.proposal_codes set attempts = attempts + 1 where quote_id = v_quote.id;
    insert into public.proposal_events (quote_id, org_id, event, ip, user_agent)
      values (v_quote.id, v_quote.org_id, 'code_failed', p_ip, left(p_user_agent, 500));
    return case when v_code.attempts + 1 >= 5 then 'expired' else 'wrong' end;
  end if;
  delete from public.proposal_codes where quote_id = v_quote.id;
  insert into public.proposal_sessions (token_hash, quote_id, expires_at)
    values (p_token_hash, v_quote.id, now() + interval '8 hours');
  delete from public.proposal_sessions where expires_at < now();
  insert into public.proposal_events (quote_id, org_id, event, ip, user_agent)
    values (v_quote.id, v_quote.org_id, 'code_verified', p_ip, left(p_user_agent, 500));
  return 'ok';
end;
$$;

-- The proposal's id when this browser's session is open for this link.
create function public.proposal_session_quote(p_link_hash text, p_token_hash text) returns uuid
language sql stable security definer set search_path = ''
as $$
  select s.quote_id from public.proposal_sessions s
   where s.token_hash = p_token_hash and s.expires_at > now()
     and s.quote_id = (private.open_proposal(p_link_hash)).id
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.proposal_open(text, inet, text)',
    'public.proposal_code_new(text, text, inet, text)',
    'public.proposal_code_check(text, text, text, inet, text)',
    'public.proposal_session_quote(text, text)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
