-- Custom referral codes, for partners and for customers who refer others
-- (Rob, January 2, 2027).
--
--   1. A dropped code can go to someone else, but never by itself: 90 days
--      after its owner drops it or leaves the program, it shows on the team's
--      Program page, and a team member releases it or keeps it blocked. Codes
--      that look like the owner's or the company's name start blocked (a name
--      in a code can look like that person recommends MioDio). Once someone
--      new takes it, new referrals made with it, through old links too, count
--      for them. Referrals made before stay with the old owner. Until someone
--      takes it, a code a referrer dropped keeps working for them.
--   2. Codes that could mislead people ("miodio", "admin") or are rude are
--      refused. A code that looks like someone else's name or brand does not
--      work until a team member approves it (only the owner of a name or
--      brand may use it). The team can change or remove any code.
--   3. A code can be changed 3 times in 30 days. Each change needs two boxes
--      ticked: the notice about point 1 (private.referral_code_notice), and
--      the promise about names and brands (private.referral_code_promise). The
--      words, the person, the time and the address are saved.
--   4. referral_check_code: what the screen shows while someone types
--      (available, taken, not allowed), with free codes that are close to it.
--   5. partner_my_referrals also says how much is on hold, payable and paid,
--      for the "Your referrals" table.
-- Older codes of the same referrer keep working, as before.

-- ---------------------------------------------------------------------
-- 1. Dropped codes, and when someone else may use one
-- ---------------------------------------------------------------------
-- review_from  the day the team may decide. Null: in use, or dropped before
--              this rule and its notice existed (stays with its owner).
-- reuse        null: not decided; released: anyone may take it; blocked (can
--              still be released); banned: nobody else, ever (...163000).
-- name_like    looks like a person's or a business's name.
alter table public.referral_codes
  add column review_from timestamptz,
  add column reuse       text check (reuse in ('released', 'blocked', 'banned')),
  add column name_like   boolean not null default false;

create function private.referral_code_wait() returns interval
language sql immutable set search_path = '' as $$ select interval '90 days' $$;

-- Does this code look like its owner's name, their brand or their company?
-- True when it holds one of the names, one of their words (4 letters or
-- more), or is itself a part of a name. It says yes too often on purpose: a
-- team member can still release a general word.
create function private.referral_code_like_name(p_referrer uuid, p_code text) returns boolean
language sql stable security definer set search_path = ''
as $$
  with code as (select regexp_replace(lower(p_code), '[^a-z]', '', 'g') as c),
  names as (
    select f.brand_name as n from public.referrers f where f.id = p_referrer
    union all select o.name from public.referrers f join public.organizations o on o.id = f.org_id where f.id = p_referrer
    union all select unnest(array[a.name, a.brand_name]) from public.partner_applications a where a.referrer_id = p_referrer
    union all
    select unnest(array[p.display_name, u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'])
      from public.referrers f
      join auth.users u on u.id = f.user_id or u.id in (select m.user_id from public.org_members m where m.org_id = f.org_id)
      left join public.profiles p on p.user_id = u.id
     where f.id = p_referrer),
  words as (
    select regexp_replace(lower(n), '[^a-z]', '', 'g') as w, true as whole from names where n is not null
    union select w, false from names, regexp_split_to_table(lower(n), '[^a-z]+') w where n is not null)
  select not exists (select 1 from public.referrers f where f.id = p_referrer)   -- owner gone: cannot tell, so yes
      or exists (select 1 from code, words
                  where length(words.w) >= 3 and (code.c = words.w
                     or (length(words.w) >= 4 and position(words.w in code.c) > 0)
                     or (words.whole and length(code.c) >= 4 and position(code.c in words.w) > 0)))
$$;

-- Could this code point to a person or a business, the owner's or someone
-- else's? Then it starts blocked.
create function private.referral_code_identifies(p_referrer uuid, p_code text) returns boolean
language plpgsql stable security definer set search_path = ''
as $$ begin
  return private.referral_code_like_name(p_referrer, p_code) or private.referral_code_match(p_referrer, p_code) is not null;
end $$;

-- A dropped code starts its wait. A code in use again starts clean. A ban
-- always stays.
create function private.referral_code_dropped() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.is_primary then
    new.review_from := null; new.name_like := false;
    new.reuse := case when new.reuse = 'banned' then 'banned' end;
  elsif old.is_primary then
    new.review_from := now() + private.referral_code_wait();
    new.name_like := private.referral_code_identifies(new.referrer_id, new.code);
    new.reuse := case when new.reuse = 'banned' then 'banned' when new.name_like then 'blocked' end;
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
    update public.referral_codes c
       set review_from = now() + private.referral_code_wait(), name_like = l.yes, reuse = case when c.reuse = 'banned' then 'banned' when l.yes then 'blocked' end
      from (select x.id, private.referral_code_identifies(new.id, x.code) as yes from public.referral_codes x
             where x.referrer_id = new.id and x.review_from is null) l
     where c.id = l.id;
  elsif old.status = 'removed' then
    update public.referral_codes set review_from = null, reuse = case when reuse = 'banned' then 'banned' end, name_like = false where referrer_id = new.id and is_primary;
    if not found and new.type = 'partner' then
      perform private.referral_new_code(new.id, new.brand_name);
    end if;
  end if;
  return null;
end;
$$;
create trigger codes_on_status after update of status on public.referrers
  for each row when (old.status is distinct from new.status) execute function private.referrer_codes_on_status();

-- Codes whose owner's records were deleted. Only the code, the day and the
-- decision: no link to a person.
create table private.deleted_codes (
  code        text primary key check (code = lower(code)),
  review_from timestamptz not null,
  reuse       text check (reuse in ('released', 'blocked', 'banned')),
  name_like   boolean not null
);
alter table private.deleted_codes enable row level security;   -- no policies: only the functions below
revoke all on private.deleted_codes from public, anon, authenticated, service_role;

create function private.referral_code_deleted() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_like boolean := old.name_like;
begin
  if old.review_from is null then v_like := private.referral_code_identifies(old.referrer_id, old.code); end if;
  insert into private.deleted_codes (code, review_from, reuse, name_like)
  values (lower(old.code), coalesce(old.review_from, now() + private.referral_code_wait()),
          coalesce(old.reuse, case when v_like then 'blocked' end), v_like)
  on conflict (code) do update set review_from = excluded.review_from, reuse = excluded.reuse, name_like = excluded.name_like;
  return null;
end;
$$;
create trigger deleted after delete on public.referral_codes
  for each row execute function private.referral_code_deleted();

-- A deleted code comes back only when the team released it, whoever adds it;
-- it then leaves the list. This runs AFTER the insert on purpose: if the old
-- code is being deleted at the same moment, the insert waits for that first,
-- and then sees it in the list.
create function private.referral_code_not_deleted() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from private.deleted_codes where code = lower(new.code) and reuse = 'released';
  if exists (select 1 from private.deleted_codes d where d.code = lower(new.code)) then
    raise exception 'This code is not free' using errcode = 'unique_violation';
  end if;
  return null;
end;
$$;
create trigger not_deleted after insert or update of code on public.referral_codes
  for each row execute function private.referral_code_not_deleted();

-- Is this code out of reach for someone new: in use, waiting or blocked, or
-- asked for by someone else and waiting for the team?
create function private.referral_code_taken(p_code text, p_for uuid default null) returns boolean
language plpgsql stable security definer set search_path = ''
as $$ begin
  return exists (select 1 from public.referral_codes c where lower(c.code) = lower(p_code) and c.reuse is distinct from 'released')
      or exists (select 1 from private.deleted_codes d where d.code = lower(p_code) and d.reuse is distinct from 'released')
      or exists (select 1 from private.referral_code_changes h
                  where lower(h.code) = lower(p_code) and h.review = 'pending' and h.referrer_id is distinct from p_for);
end $$;

-- A code the portal made up itself: 8 letters and digits.
create function private.referral_code_automatic(p_code text) returns boolean
language sql immutable set search_path = '' as $$ select p_code ~ '^[0-9a-f]{8}$' and p_code ~ '[0-9]' $$;

-- The team's list: dropped codes whose 90 days are over, undecided ones first.
-- owner: who had the code, to help decide (empty once their records are gone).
-- Codes the portal made up itself (8 letters and digits) are left out: nobody
-- would choose one, and they simply stay blocked. So are banned codes, and
-- codes with a request that waits for an answer.
create function public.referral_codes_to_review()
returns table (code text, review_from timestamptz, reuse text, name_like boolean, owner text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select x.* from (
      select c.code, c.review_from, c.reuse, c.name_like, coalesce(o.name, f.brand_name)
        from public.referral_codes c
        join public.referrers f on f.id = c.referrer_id
        left join public.organizations o on o.id = f.org_id
      union all select d.code, d.review_from, d.reuse, d.name_like, null from private.deleted_codes d) x (code, review_from, reuse, name_like, owner)
     where x.review_from <= now() and not private.referral_code_automatic(x.code) and x.reuse is distinct from 'banned'
       and not exists (select 1 from private.referral_code_requests q where q.code = lower(x.code) and q.status = 'pending')
     order by (x.reuse is not null), x.review_from limit 200;
end;
$$;

-- Release a dropped code, or keep it blocked (affiliates.manage).
create function public.referral_code_decide(p_code text, p_reuse text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.referral_not_viewing();
  if not private.has_permission('affiliates.manage', null) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_reuse is null or p_reuse not in ('released', 'blocked') then
    raise exception 'Unknown decision' using errcode = 'invalid_parameter_value';
  end if;
  update public.referral_codes set reuse = p_reuse
   where lower(code) = lower(p_code) and review_from <= now() and reuse is distinct from 'banned'
     and not exists (select 1 from private.referral_code_requests q where q.code = lower(p_code) and q.status = 'pending');
  if not found then
    update private.deleted_codes set reuse = p_reuse where code = lower(p_code) and review_from <= now() and reuse is distinct from 'banned';
    -- Someone took it back, its 90 days are not over, a request waits, or it is banned.
    if not found then raise exception 'Nothing to decide' using errcode = 'no_data_found'; end if;
  end if;
  perform private.write_audit('referral_code.' || p_reuse, null, 'referral_codes', lower(p_code), 'Decided about a dropped referral code', jsonb_build_object('reuse', p_reuse));
end;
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

-- Well-known brands. Not a full list of trademarks: nobody has one. The
-- promise, the names below and the team's own look cover the rest. Add a
-- brand with a new row. inside: also counts within a longer word; false for
-- brands that are everyday words or very short.
create table private.brand_words (word text primary key check (word ~ '^[a-z]{2,40}$'), inside boolean not null);
alter table private.brand_words enable row level security;
revoke all on private.brand_words from public, anon, authenticated, service_role;
insert into private.brand_words
select unnest(array['google', 'youtube', 'gmail', 'facebook', 'instagram', 'whatsapp', 'tiktok', 'linkedin', 'pinterest', 'snapchat', 'twitter',
  'reddit', 'microsoft', 'windows', 'iphone', 'android', 'samsung', 'openai', 'chatgpt', 'anthropic', 'claude', 'copilot', 'nvidia', 'intel',
  'salesforce', 'hubspot', 'quickbooks', 'intuit', 'mailchimp', 'shopify', 'wordpress', 'squarespace', 'godaddy', 'hostinger', 'cloudflare',
  'vercel', 'supabase', 'github', 'twilio', 'zapier', 'airtable', 'dropbox', 'docusign', 'calendly', 'netflix', 'spotify', 'disney', 'airbnb',
  'doordash', 'instacart', 'walmart', 'costco', 'homedepot', 'bestbuy', 'walgreens', 'starbucks', 'mcdonalds', 'burgerking', 'chickfila', 'chipotle',
  'dunkin', 'cocacola', 'pepsi', 'gatorade', 'redbull', 'adidas', 'reebok', 'underarmour', 'lululemon', 'gucci', 'chanel', 'louisvuitton', 'rolex',
  'toyota', 'honda', 'nissan', 'hyundai', 'chevrolet', 'mercedes', 'porsche', 'ferrari', 'tesla', 'spacex', 'boeing', 'paypal', 'venmo', 'cashapp',
  'mastercard', 'americanexpress', 'wellsfargo', 'bankofamerica', 'citibank', 'fidelity', 'statefarm', 'allstate', 'geico', 'verizon', 'tmobile',
  'comcast', 'xfinity', 'fedex', 'usps', 'angieslist', 'thumbtack', 'servicetitan', 'housecallpro', 'zillow', 'realtor', 'remax', 'kellerwilliams',
  'servpro', 'stanleysteemer', 'mollymaid', 'merrymaids', 'rotorooter', 'terminix', 'orkin', 'trugreen', 'sherwinwilliams', 'nintendo', 'playstation',
  'pokemon', 'marvel', 'barbie', 'peloton', 'tupperware', 'kleenex', 'clorox', 'lysol', 'swiffer', 'febreze']), true
union all
select unnest(array['apple', 'amazon', 'aws', 'meta', 'ibm', 'oracle', 'adobe', 'canva', 'notion', 'slack', 'zoom', 'stripe', 'square', 'wix', 'yelp',
  'uber', 'lyft', 'ebay', 'etsy', 'target', 'lowes', 'subway', 'nike', 'puma', 'gap', 'prada', 'ford', 'bmw', 'audi', 'visa', 'chase', 'amex', 'ups',
  'att', 'hulu', 'hbo', 'nfl', 'nba', 'mlb', 'lego', 'xbox', 'sony', 'dell', 'angi', 'aflac', 'shell', 'delta', 'tide', 'dove']), false;

-- Could this code be someone else's name or brand?
--   'brand'  one of the well-known brands above
--   'name'   the full name of another company, partner or person in the portal
--   null     neither
create function private.referral_code_match(p_referrer uuid, p_code text) returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_plain  text := translate(lower(p_code), '013457', 'oieast');      -- look-alikes, as above
  v_joined text := regexp_replace(v_plain, '[^a-z]', '', 'g');
  v_parts  text[] := regexp_split_to_array(v_plain, '[^a-z]+');
  v_org    uuid;
  v_user   uuid;
begin
  if exists (select 1 from private.brand_words b
              where b.word = v_joined or b.word = any (v_parts) or (b.inside and position(b.word in v_joined) > 0)) then
    return 'brand';
  end if;
  select f.org_id, f.user_id into v_org, v_user from public.referrers f where f.id = p_referrer;
  if exists (
    select 1 from (
      select o.name from public.organizations o where o.id is distinct from v_org
      union all select f.brand_name from public.referrers f where f.id is distinct from p_referrer
      union all select p.display_name from public.profiles p
                 where p.user_id is distinct from v_user
                   and not exists (select 1 from public.org_members m where m.org_id = v_org and m.user_id = p.user_id)) x (n)
     cross join lateral (select regexp_replace(lower(x.n), '[^a-z]', '', 'g')) y (w)
     where length(y.w) >= 5 and position(y.w in v_joined) > 0) then
    return 'name';
  end if;
  return null;
end;
$$;

-- What a person confirms about a code they choose (Partner Terms 8.5,
-- Referral Terms 7.3). The only place these words live.
create function private.referral_code_promise() returns text
language sql immutable set search_path = ''
as $$ select 'This code does not use another person''s name or nickname, or a brand, product or trademark name I do not own.'::text $$;

-- ---------------------------------------------------------------------
-- 3. Saving a code, at most 3 changes in 30 days
-- ---------------------------------------------------------------------
-- One row for each change: it counts the changes, and it is the proof that
-- the person accepted the notice and made the promise. review: null when the
-- code worked at once; else the team's answer. Goes when the referrer's records go.
create table private.referral_code_changes (
  id          bigint generated always as identity primary key,
  referrer_id uuid not null references public.referrers (id) on delete cascade,
  changed_at  timestamptz not null default now(),
  old_code    text,              -- the code they dropped
  code        text not null,     -- the code they chose
  notice_text text not null,     -- the exact words they accepted
  promise_text text not null,    -- and the exact words they confirmed
  review      text check (review in ('pending', 'approved', 'denied', 'withdrawn')),
  matched     text check (matched in ('brand', 'name')),    -- why it needs a look
  answer      text check (length(answer) <= 500),           -- the short reason of a denial
  decided_by  uuid references auth.users (id) on delete set null,
  decided_at  timestamptz,
  user_id     uuid references auth.users (id) on delete set null,
  ip          inet,
  ip_source   text,
  user_agent  text check (length(user_agent) <= 400)
);
-- One waiting code for each referrer, and one referrer for each waiting code.
create unique index referral_code_changes_waiting on private.referral_code_changes (referrer_id) where review = 'pending';
create unique index referral_code_changes_held on private.referral_code_changes (lower(code)) where review = 'pending';
create index referral_code_changes_decider on private.referral_code_changes (decided_by);
create index referral_code_changes_user on private.referral_code_changes (user_id);
create index referral_code_changes_referrer on private.referral_code_changes (referrer_id, changed_at);
alter table private.referral_code_changes enable row level security;
revoke all on private.referral_code_changes from public, anon, authenticated, service_role;

-- Makes a code the referrer's own code. The callers checked that it is free.
create function private.referral_apply_code(p_referrer uuid, p_code text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.referral_codes set is_primary = false where referrer_id = p_referrer and is_primary;
  -- One of their own earlier codes, or a released one, moves to them. Visits
  -- and referrals made before keep their own referrer.
  update public.referral_codes set referrer_id = p_referrer, code = p_code, is_primary = true where lower(code) = lower(p_code);
  if not found then insert into public.referral_codes (referrer_id, code) values (p_referrer, p_code); end if;
end;
$$;

-- The one way both programs save a chosen code. The callers below check who
-- is asking. p_notice and p_promise are the words on the screen, both ticked.
-- Answers 'ok' | 'review' | 'taken' | 'blocked' | 'limit'. 'review': it looks
-- like a name or a brand, so the team looks first; their old code stays.
create function private.referral_save_code(p_referrer uuid, p_code text, p_notice text, p_promise text, p_user_agent text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_row   public.referral_codes;
  v_old   text;
  v_addr  record;
  v_match text;
begin
  if p_code is null or p_code !~ '^[A-Za-z0-9_-]{3,32}$' then
    raise exception 'A code is 3 to 32 letters, digits, - or _' using errcode = 'invalid_parameter_value';
  end if;
  if p_notice is distinct from private.referral_code_notice() or p_promise is distinct from private.referral_code_promise() then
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
    if private.referral_code_taken(p_code, p_referrer) then return 'taken'; end if;
    v_match := private.referral_code_match(p_referrer, p_code);
  end if;
  if (select count(*) from private.referral_code_changes
       where referrer_id = p_referrer and changed_at > now() - interval '30 days') >= 3 then
    return 'limit';
  end if;

  select * into v_addr from private.client_address();
  update private.referral_code_changes set review = 'withdrawn' where referrer_id = p_referrer and review = 'pending';
  insert into private.referral_code_changes (referrer_id, old_code, code, notice_text, promise_text, review, matched, user_id, ip, ip_source, user_agent)
  values (p_referrer, v_old, p_code, p_notice, p_promise, case when v_match is not null then 'pending' end, v_match,
          (select auth.uid()), v_addr.ip, v_addr.source, left(p_user_agent, 400));
  if v_match is not null then return 'review'; end if;
  perform private.referral_apply_code(p_referrer, p_code);
  return 'ok';
exception when unique_violation then
  return 'taken';   -- someone else saved it a moment earlier
end;
$$;

-- Both doors: only an active referrer may change a code.
drop function public.referral_rename_code(uuid, text);
create function public.referral_rename_code(p_org uuid, p_code text, p_notice text default null, p_promise text default null, p_user_agent text default null) returns text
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
  return private.referral_save_code(v_ref, p_code, p_notice, p_promise, p_user_agent);
end;
$$;

drop function public.partner_rename_code(text);
create function public.partner_rename_code(p_code text, p_notice text default null, p_promise text default null, p_user_agent text default null) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_ref uuid := (select private.my_partner_id());
begin
  perform private.referral_not_viewing();
  if v_ref is null or not exists (select 1 from public.referrers where id = v_ref and status = 'active') then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  return private.referral_save_code(v_ref, p_code, p_notice, p_promise, p_user_agent);
end;
$$;

-- The first code of a new partner comes from their brand name. A name that is
-- not new or not allowed gets a random code instead. A name made here never
-- takes over a code someone else had, and never uses someone else's name or a
-- well-known brand.
create or replace function private.referral_new_code(p_referrer uuid, p_brand text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_code text := left(btrim(regexp_replace(lower(coalesce(p_brand, '')), '[^a-z0-9]+', '-', 'g'), '-'), 32);
begin
  if length(v_code) < 3 or private.referral_code_blocked(v_code) or private.referral_code_match(p_referrer, v_code) is not null
     or private.referral_code_taken(v_code) then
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
-- Answers {"state", "suggestions", "left", "next_at", "notice", "promise", "waiting"}:
--   state        current | yours | available | review | taken | blocked | invalid
--                (review: a well-known brand, the team looks first. A name from
--                the portal is NOT told here, only after saving: otherwise
--                anyone could find out which companies are our customers.)
--   suggestions  up to 3 free codes close to a taken one
--   left         how many changes are left now
--   next_at      when the next change opens, if none is left
--   notice, promise   the words to accept before saving
--   waiting      a code of theirs the team is looking at, or null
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
    when private.referral_code_taken(p_code, v_ref) then 'taken'
    when private.referral_code_match(v_ref, p_code) = 'brand' then 'review'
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
    'notice', private.referral_code_notice(), 'promise', private.referral_code_promise(),
    'waiting', (select h.code from private.referral_code_changes h where h.referrer_id = v_ref and h.review = 'pending'));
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
  private.referral_code_wait(), private.referral_code_automatic(text), private.referral_code_dropped(), private.referrer_codes_on_status(),
  private.referral_code_deleted(), private.referral_code_not_deleted(), private.referral_code_like_name(uuid, text), private.referral_code_taken(text, uuid),
  private.referral_code_identifies(uuid, text), private.referral_code_match(uuid, text), private.referral_code_promise(), private.referral_apply_code(uuid, text),
  private.referral_code_blocked(text), private.referral_save_code(uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.referral_check_code(text, uuid), public.partner_my_referrals(),
  public.referral_codes_to_review(), public.referral_code_decide(text, text),
  public.referral_rename_code(uuid, text, text, text, text), public.partner_rename_code(text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.referral_check_code(text, uuid), public.partner_my_referrals(),
  public.referral_codes_to_review(), public.referral_code_decide(text, text),
  public.referral_rename_code(uuid, text, text, text, text), public.partner_rename_code(text, text, text, text) to authenticated;
