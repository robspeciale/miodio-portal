-- Requests about referral codes, and what the team can do with any code.
--
-- PART 1. "Never reuse this code": a partner or a customer asks that nobody else ever
-- gets one of their codes (Rob, January 2, 2027).
--
--   * The only accepted grounds are that the code is the person's or their
--     business's name, nickname or social media name, or their brand, product
--     or trademark (legal answer of 2027-01-02, section 3). The list of
--     grounds is in ONE place: private.referral_code_grounds().
--   * While a request waits, nobody can take the code and the team cannot
--     release it.
--   * Approved: referral_codes.reuse = 'banned', for good. Denied: the code
--     goes back to the normal path (90 days, then the team releases it or
--     keeps it blocked).
--   * One request for each code and person, so an answer is final.
--   * The request (ground, details, answer) is personal data: it is deleted
--     with the referrer's records. The ban itself keeps only the code.

-- PART 2. A chosen code that looks like a name or a brand waits for the team
-- (referral_code_changes.review), and the team can change or remove any code.

-- ---------------------------------------------------------------------
-- 1. Never reuse this code
-- ---------------------------------------------------------------------
create function private.referral_code_grounds() returns text[]
language sql immutable set search_path = '' as $$ select array['my_name', 'business_name', 'nickname', 'brand'] $$;

create table private.referral_code_requests (
  id           uuid primary key default gen_random_uuid(),
  referrer_id  uuid not null references public.referrers (id) on delete cascade,
  code         text not null check (code = lower(code)),
  grounds      text[] not null check (cardinality(grounds) between 1 and 5),
  details      text check (length(details) <= 1000),
  requested_by uuid references auth.users (id) on delete set null,
  requested_at timestamptz not null default now(),
  status       text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  answer       text check (length(answer) <= 500),   -- the short reason of a denial
  decided_by   uuid references auth.users (id) on delete set null,
  decided_at   timestamptz,
  unique (referrer_id, code)
);
create index referral_code_requests_pending on private.referral_code_requests (requested_at) where status = 'pending';
create index referral_code_requests_by on private.referral_code_requests (requested_by);
create index referral_code_requests_decider on private.referral_code_requests (decided_by);
alter table private.referral_code_requests enable row level security;   -- no policies: only the functions below
revoke all on private.referral_code_requests from public, anon, authenticated, service_role;

-- The signed-in person's own referrer: p_org for a customer, null for a partner.
-- Also after they left the program.
create function private.my_code_owner(p_org uuid) returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ref uuid;
begin
  if p_org is null then
    v_ref := (select private.my_partner_id());
  elsif private.has_permission('referrals.share', p_org) then
    select id into v_ref from public.referrers where org_id = p_org and type = 'client';
  end if;
  return v_ref;
end;
$$;

-- Their codes that someone else could get one day, newest first:
-- [{code, in_use, request: null | 'pending' | 'approved' | 'denied', answer}].
-- in_use: their code now, in a program they have not left. Left out: codes the
-- portal made up itself, and codes dropped before reuse existed.
create function public.referral_my_codes(p_org uuid default null) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('code', c.code, 'in_use', c.review_from is null,
                                               'request', q.status, 'answer', q.answer)
                            order by c.review_from desc nulls first, c.code), '[]')
    from public.referral_codes c
    left join private.referral_code_requests q on q.referrer_id = c.referrer_id and q.code = lower(c.code)
   where c.referrer_id = private.my_code_owner(p_org) and (c.is_primary or c.review_from is not null)
     and not private.referral_code_automatic(c.code)
$$;

create function public.referral_code_request(p_code text, p_org uuid, p_grounds text[], p_details text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref uuid := private.my_code_owner(p_org);
  v_id  uuid;
begin
  perform private.referral_not_viewing();
  if v_ref is null then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(cardinality(p_grounds), 0) = 0 or not p_grounds <@ private.referral_code_grounds() then
    raise exception 'Choose a reason' using errcode = 'invalid_parameter_value';
  end if;
  -- The lock waits for anyone who is taking this code right now.
  select c.id into v_id from public.referral_codes c where lower(c.code) = lower(p_code) and c.referrer_id = v_ref for update;
  if v_id is null then
    raise exception 'Not your code' using errcode = 'no_data_found';
  end if;
  insert into private.referral_code_requests (referrer_id, code, grounds, details, requested_by)
  values (v_ref, lower(p_code), array(select distinct g from unnest(p_grounds) g order by g),
          left(nullif(btrim(p_details), ''), 1000), (select auth.uid()));   -- asked before: unique_violation
  -- A released code that nobody took yet is held again.
  update public.referral_codes set reuse = null where id = v_id and reuse = 'released';
  perform private.write_audit('referral_code.request', p_org, 'referral_codes', lower(p_code), 'Asked that a referral code is never reused', '{}');
end;
$$;

-- The team's list. name_like: the same check that blocks name codes.
create function public.referral_code_requests_waiting()
returns table (id uuid, code text, owner text, person text, grounds text[], details text, name_like boolean, requested_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select q.id, q.code, coalesce(o.name, f.brand_name),
           coalesce(nullif(btrim(p.display_name), ''), u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'),
           q.grounds, q.details, private.referral_code_like_name(q.referrer_id, q.code), q.requested_at
      from private.referral_code_requests q
      join public.referrers f on f.id = q.referrer_id
      left join public.organizations o on o.id = f.org_id
      left join auth.users u on u.id = q.requested_by
      left join public.profiles p on p.user_id = q.requested_by
     where q.status = 'pending' order by q.requested_at limit 200;
end;
$$;

-- Approve or deny. Answers {"code", "email", "user_id"} for the email to the
-- person who asked (email is null if their login is gone).
create function public.referral_code_request_decide(p_id uuid, p_approve boolean, p_answer text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row private.referral_code_requests;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_approve is null or (not p_approve and nullif(btrim(p_answer), '') is null) then
    raise exception 'A denial needs a reason' using errcode = 'invalid_parameter_value';
  end if;
  update private.referral_code_requests
     set status = case when p_approve then 'approved' else 'denied' end,
         answer = case when not p_approve then left(btrim(p_answer), 500) end,
         decided_by = (select auth.uid()), decided_at = now()
   where id = p_id and status = 'pending' returning * into v_row;
  if v_row.id is null then
    raise exception 'Nothing to decide' using errcode = 'no_data_found';
  end if;
  if p_approve then
    update public.referral_codes set reuse = 'banned' where lower(code) = v_row.code and referrer_id = v_row.referrer_id;
  end if;
  perform private.write_audit('referral_code.request_' || v_row.status, null, 'referral_codes', v_row.code,
    'Answered a request to never reuse a referral code', '{}');
  return jsonb_build_object('code', v_row.code, 'user_id', v_row.requested_by,
    'email', (select u.email from auth.users u where u.id = v_row.requested_by));
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Codes that wait for the team, and changing or removing any code
-- ---------------------------------------------------------------------

-- Who to write to about a referrer's code: the partner, or the company's Owners.
create function private.referrer_emails(p_referrer uuid) returns text[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(distinct u.email::text), '{}')
    from public.referrers f
    join auth.users u on u.id = f.user_id
      or u.id in (select m.user_id from public.org_members m where m.org_id = f.org_id and m.role = 'owner' and m.status = 'active')
   where f.id = p_referrer and u.email is not null
$$;

-- {"waiting": codes to approve or deny, "recent": codes people chose in the
-- last 30 days that work now, so the team can look at those too}.
create function public.referral_codes_chosen() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_waiting jsonb;
  v_recent  jsonb;
begin
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'code', h.code, 'owner', coalesce(o.name, f.brand_name),
                            'matched', h.matched, 'at', h.changed_at) order by h.changed_at), '[]') into v_waiting
    from private.referral_code_changes h join public.referrers f on f.id = h.referrer_id
    left join public.organizations o on o.id = f.org_id where h.review = 'pending';
  select coalesce(jsonb_agg(x.r), '[]') into v_recent from (
    select jsonb_build_object('code', c.code, 'owner', coalesce(o.name, f.brand_name), 'at', h.changed_at) as r
      from private.referral_code_changes h
      join public.referral_codes c on c.referrer_id = h.referrer_id and c.code = h.code and c.is_primary
      join public.referrers f on f.id = h.referrer_id
      left join public.organizations o on o.id = f.org_id
     where h.changed_at > now() - interval '30 days' and (h.review is null or h.review = 'approved')
     order by h.changed_at desc limit 50) x;
  return jsonb_build_object('waiting', v_waiting, 'recent', v_recent);
end;
$$;

-- Approve (the code becomes theirs) or deny. Answers {"code", "old",
-- "notice", "emails"}: old is the code they stop using now (only when approved),
-- notice the words they accepted about that.
create function public.referral_code_review(p_id bigint, p_approve boolean, p_answer text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row private.referral_code_changes;
  v_old text;
begin
  perform private.referral_not_viewing();
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_approve is null or (not p_approve and nullif(btrim(p_answer), '') is null) then
    raise exception 'A denial needs a reason' using errcode = 'invalid_parameter_value';
  end if;
  update private.referral_code_changes
     set review = case when p_approve then 'approved' else 'denied' end,
         answer = case when not p_approve then left(btrim(p_answer), 500) end,
         decided_by = (select auth.uid()), decided_at = now()
   where id = p_id and review = 'pending' returning * into v_row;
  if v_row.id is null then
    raise exception 'Nothing to decide' using errcode = 'no_data_found';
  end if;
  if p_approve then
    perform 1 from public.referrers where id = v_row.referrer_id and status = 'active' for update;
    if not found then raise exception 'They left the program' using errcode = 'no_data_found'; end if;
    perform 1 from public.referral_codes where lower(code) = lower(v_row.code) for update;
    -- Its earlier owner took it back, or asked that it is never reused.
    if private.referral_code_taken(v_row.code, v_row.referrer_id) then
      raise exception 'This code is not free any more' using errcode = 'no_data_found';
    end if;
    select c.code into v_old from public.referral_codes c where c.referrer_id = v_row.referrer_id and c.is_primary;
    perform private.referral_apply_code(v_row.referrer_id, v_row.code);
  end if;
  perform private.write_audit('referral_code.choice_' || v_row.review, null, 'referral_codes', lower(v_row.code),
    'Decided about a code someone chose', '{}');
  return jsonb_build_object('code', v_row.code, 'old', v_old, 'notice', v_row.notice_text, 'emails', to_jsonb(private.referrer_emails(v_row.referrer_id)));
end;
$$;

-- Take a code away at once (Partner Terms 8.5, Referral Terms 7.3). Its links
-- stop working for everyone, and nobody gets it unless the team releases it
-- after 90 days. If it was the person's own code, they get p_new, or a code
-- made by the portal. Answers {"code", "new", "emails"}; new is null when
-- they keep the code they have.
create function public.referral_code_remove(p_code text, p_new text, p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row public.referral_codes;
  v_new text := nullif(btrim(p_new), '');
begin
  perform private.referral_not_viewing();
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'Give a reason' using errcode = 'invalid_parameter_value';
  end if;
  select * into v_row from public.referral_codes where lower(code) = lower(btrim(p_code)) for update;
  if v_row.id is null then
    raise exception 'No such code' using errcode = 'no_data_found';
  end if;
  if v_new is not null and (v_new !~ '^[A-Za-z0-9_-]{3,32}$' or private.referral_code_blocked(v_new) or private.referral_code_taken(v_new)) then
    raise exception 'The new code is not free' using errcode = 'unique_violation';
  end if;
  -- The row stays (the visits belong to it) under a name nobody knows; the
  -- code itself goes to the list of codes without an owner, blocked.
  update public.referral_codes set code = '0' || substr(md5(gen_random_uuid()::text), 1, 7), is_primary = false where id = v_row.id;
  insert into private.deleted_codes (code, review_from, reuse, name_like)
  values (lower(v_row.code), now() + private.referral_code_wait(), case when v_row.reuse = 'banned' then 'banned' else 'blocked' end, true);
  if not v_row.is_primary then v_new := null;
  elsif v_new is null then v_new := private.referral_new_code(v_row.referrer_id, null);
  else perform private.referral_apply_code(v_row.referrer_id, v_new);
  end if;
  perform private.write_audit('referral_code.removed', null, 'referral_codes', lower(v_row.code), 'Took a referral code away', '{}');
  return jsonb_build_object('code', v_row.code, 'new', v_new, 'emails', to_jsonb(private.referrer_emails(v_row.referrer_id)));
end;
$$;

revoke all on function private.referrer_emails(uuid) from public, anon, authenticated, service_role;
revoke all on function public.referral_codes_chosen(), public.referral_code_review(bigint, boolean, text),
  public.referral_code_remove(text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.referral_codes_chosen(), public.referral_code_review(bigint, boolean, text),
  public.referral_code_remove(text, text, text) to authenticated;
revoke all on function private.referral_code_grounds(), private.my_code_owner(uuid) from public, anon, authenticated, service_role;
revoke all on function public.referral_my_codes(uuid), public.referral_code_request(text, uuid, text[], text),
  public.referral_code_requests_waiting(), public.referral_code_request_decide(uuid, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.referral_my_codes(uuid), public.referral_code_request(text, uuid, text[], text),
  public.referral_code_requests_waiting(), public.referral_code_request_decide(uuid, boolean, text) to authenticated;
