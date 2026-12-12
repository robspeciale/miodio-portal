-- =====================================================================
-- Stage 2: quotes, agreements (contracts) and built-in e-signature
--
-- What this file sets up, in plain words:
--   1. contract_templates  the agreement wording, with {{merge_fields}},
--                          kept in numbered versions. A version that has
--                          been put to use is never edited again: a change
--                          is a new version.
--   2. quotes              what MioDio offers one client: scope, lines,
--                          total, deposit share, and a status that moves
--                          ai_draft -> draft -> approved -> sent -> accepted
--                          (or declined / expired / void).
--   3. quote_items         the lines of a quote, each from the offer catalog.
--   4. contracts           the agreement for one accepted quote: the template
--                          with the quote merged in, FROZEN, with its SHA-256
--                          fingerprint. A change later means a NEW contract;
--                          a signed one is never touched.
--   5. signatures          each signature (typed or drawn), with the consent
--                          version, time, IP address and device. Never edited.
--   6. signature_events    sent, viewed, consented, signed, downloaded: the
--                          trail printed on the last page of the signed PDF.
--                          Never edited.
--
-- The rules the database itself enforces (so a bug in a screen cannot
-- break them):
--   * A quote is approved and sent only by quotes.approve_send (admins and
--     superadmins), never by a manager.
--   * A quote cannot be approved while any line for a "quoted" offer (AI
--     Fibers, custom software) has no price, or while it has no lines.
--   * An AI draft (status ai_draft) never carries a price on a quoted line
--     (Build spec, "No AI price for quoted offers").
--   * Once approved, a quote's content is locked; staff can reopen it to
--     draft (which clears the approval) until it is sent.
--   * Only the client's Owner accepts a quote or signs an agreement, and
--     never while a superadmin is viewing as the client.
--   * Contracts, signatures and events are written only by the functions
--     below; browsers can only read them.
--
-- Who counts as "the Owner" while the company is still a lead: the role
-- table gives a lead company's people the small "lead" set (no
-- quotes.accept, no contracts.sign). The plan says the buyer of a GrokBot
-- Command Center plan is made the Owner and signs before the company becomes
-- a client. So private.owner_can() below also lets the ACTIVE OWNER of a
-- lead company (who holds offers.buy) accept and sign. A Member never can.
-- (Decision recorded in docs/review/agreements.md.)
--
-- Numbering: this worker's range is 20261212101000 to 20261212101900.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Helpers
-- ---------------------------------------------------------------------

-- May the signed-in person do `perm` (quotes.accept or contracts.sign) for
-- this company AS ITS OWNER? True when the role table says so (a client's
-- Owner), or when they are the active Owner of a company that is still a
-- lead and may buy online (offers.buy). A personal denial still wins.
create function private.owner_can(perm text, target_org uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.has_permission(perm, target_org)
      or (
        private.has_permission('offers.buy', target_org)
        and exists (select 1 from public.org_members m
                     where m.org_id = target_org and m.user_id = (select auth.uid())
                       and m.status = 'active' and m.role = 'owner')
        and not exists (select 1 from public.permission_overrides o
                         where o.user_id = (select auth.uid()) and o.permission_key = perm
                           and o.effect = 'deny'
                           and (o.org_id is null or o.org_id = target_org))
      )
$$;
grant execute on function private.owner_can(text, uuid) to authenticated;

-- Lets the server ask the same question for a page (to show or hide the
-- Accept, Sign and Buy buttons). Like public.can, it answers only about the
-- signed-in person making the call.
create function public.can_as_owner(perm text, target_org uuid) returns boolean
language sql stable set search_path = ''
as $$ select private.owner_can(perm, target_org) $$;
revoke all on function public.can_as_owner(text, uuid) from public, anon;
grant execute on function public.can_as_owner(text, uuid) to authenticated;

-- The functions below that do the "Server" steps (accepting a quote,
-- building a contract, signing) switch this on for their own transaction,
-- so the quote guard lets their status changes through. A browser cannot
-- switch it on: it can only call the public functions, which check their
-- own permissions first and switch it off again before returning.
create function private.agreements_server() returns boolean
language sql stable set search_path = ''
as $$ select coalesce(current_setting('app.agreements_server', true), '') = 'on' $$;

-- ---------------------------------------------------------------------
-- 1. Contract templates (versioned wording with merge fields)
--    Access: Read: staff. Write: content.manage (admins, superadmins).
-- ---------------------------------------------------------------------

-- Status list:
--   draft    being written; may be edited or deleted
--   active   the version in use for its key (one per key at most)
--   retired  an older version; kept because signed contracts point at it
-- Once a version leaves draft, its key, title and body never change.
create table public.contract_templates (
  id           uuid primary key default gen_random_uuid(),
  -- Which agreement this is, e.g. "gcc_standard" or "services_general".
  key          text not null check (key ~ '^[a-z][a-z0-9_]{1,59}$'),
  -- 1, 2, 3... per key. Set by the database (see the trigger below).
  version      integer not null default 0 check (version >= 0),
  title        text not null check (length(title) between 1 and 200),
  -- The wording, with merge fields like {{client_company}}. The list of
  -- fields lives in src/lib/agreements/merge.ts.
  body         text not null check (length(body) between 1 and 100000),
  status       text not null default 'draft' check (status in ('draft', 'active', 'retired')),
  created_by   uuid default auth.uid() references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  activated_at timestamptz,
  unique (key, version)
);
-- At most one active version per agreement.
create unique index contract_templates_one_active on public.contract_templates (key) where status = 'active';

-- Numbers a new version and keeps used versions frozen.
create function private.contract_template_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Every new version starts as a draft with the next number for its key.
    -- (Migrations seed active rows directly; they run with no user.)
    if (select auth.uid()) is not null then
      new.status := 'draft';
      new.activated_at := null;
    end if;
    select coalesce(max(t.version), 0) + 1 into new.version
      from public.contract_templates t where t.key = new.key;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'Only a draft template can be deleted' using errcode = 'check_violation';
    end if;
    return old;
  end if;

  -- UPDATE
  if new.key is distinct from old.key or new.version is distinct from old.version
     or new.created_by is distinct from old.created_by or new.created_at is distinct from old.created_at then
    raise exception 'A template''s key and version never change' using errcode = 'check_violation';
  end if;
  if old.status <> 'draft' and (new.title is distinct from old.title or new.body is distinct from old.body) then
    raise exception 'This template version is in use: save the change as a new version'
      using errcode = 'check_violation';
  end if;
  -- Allowed status moves: draft -> active, active -> retired.
  if new.status is distinct from old.status then
    if not ((old.status = 'draft' and new.status = 'active') or (old.status = 'active' and new.status = 'retired')) then
      raise exception 'A template moves only from draft to active to retired' using errcode = 'check_violation';
    end if;
    if new.status = 'active' then
      new.activated_at := now();
      -- The version it replaces retires first, so "one active per key" holds.
      update public.contract_templates set status = 'retired'
       where key = new.key and status = 'active' and id <> new.id;
    end if;
  end if;
  return new;
end;
$$;
create trigger contract_template_guard before insert or update or delete on public.contract_templates
  for each row execute function private.contract_template_guard();

-- Which agreement an offer sold online uses (the Build spec's "its contract
-- template"). Points at a template KEY, so the active version is always used.
alter table public.offers
  add column contract_template_key text check (contract_template_key ~ '^[a-z][a-z0-9_]{1,59}$');

-- ---------------------------------------------------------------------
-- 2. Quotes and their lines
--    Access: Read: Org once sent, staff always. Write: quotes.draft.
--    Approve and send: quotes.approve_send. Accept: Server (the functions
--    below, for the Owner).
-- ---------------------------------------------------------------------
create table public.quotes (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations (id) on delete cascade,
  -- Status list (see the top of this file for the moves the database allows):
  --   ai_draft  drafted by the AI from a new-work interview (stage 2 AI work)
  --   draft     being edited by the team
  --   approved  approved by an admin or superadmin, not yet sent
  --   sent      the client can see it and accept or decline it
  --   accepted  the Owner accepted it (or it was bought online)
  --   declined  the Owner declined it
  --   expired   it passed its valid-until date unanswered
  --   void      withdrawn by the team
  status          text not null default 'draft'
                  check (status in ('ai_draft', 'draft', 'approved', 'sent', 'accepted', 'declined', 'expired', 'void')),
  -- Where it came from: the team by hand, the AI interview, or "Buy online".
  source          text not null default 'staff' check (source in ('staff', 'ai', 'buy_online')),
  title           text not null check (length(title) between 1 and 200),
  scope           text check (length(scope) <= 20000),
  currency        text not null default 'USD' check (currency = 'USD'),
  -- Sum of the lines, in cents. Kept current by the lines' trigger.
  total_cents     bigint not null default 0 check (total_cents >= 0),
  -- The payment schedule: this share is invoiced as a deposit when the
  -- agreement is signed; the rest at milestones (50 for packages and AI
  -- Fibers, 40 for custom software).
  deposit_percent integer not null default 50 check (deposit_percent between 1 and 100),
  -- Which agreement it becomes (a contract_templates key).
  contract_template_key text not null default 'services_general'
                  check (contract_template_key ~ '^[a-z][a-z0-9_]{1,59}$'),
  valid_until     date,
  created_by      uuid default auth.uid() references auth.users (id) on delete set null,
  approved_by     uuid references auth.users (id) on delete set null,
  approved_at     timestamptz,
  sent_at         timestamptz,
  accepted_by     uuid references auth.users (id) on delete set null,
  accepted_at     timestamptz,
  declined_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (id, org_id)
);
create index quotes_org_idx    on public.quotes (org_id, created_at desc);
create index quotes_status_idx on public.quotes (status);

create table public.quote_items (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null,
  quote_id         uuid not null,
  offer_id         uuid not null references public.offers (id) on delete restrict,
  -- Copied from the offer by the trigger: is this line listed or quoted?
  pricing          public.offer_pricing not null default 'listed',
  description      text check (length(description) <= 2000),
  quantity         integer not null default 1 check (quantity between 1 and 1000),
  -- Price of one unit, in cents. A listed line gets the catalog price in
  -- force when left empty. A quoted line stays empty until the team prices it.
  unit_price_cents integer check (unit_price_cents >= 0),
  position         integer not null default 0,
  created_at       timestamptz not null default now(),
  foreign key (quote_id, org_id) references public.quotes (id, org_id) on delete cascade
);
create index quote_items_quote_idx on public.quote_items (quote_id, position);
create index quote_items_org_idx   on public.quote_items (org_id);
create index quote_items_offer_idx on public.quote_items (offer_id);

-- The status moves a quote may make, who may make them, and what locks.
create function private.quote_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_server boolean := private.agreements_server();
  v_ok     boolean;
begin
  if tg_op = 'INSERT' then
    -- A new quote is a draft (the team, or "Buy online" before it is
    -- accepted) or an AI draft (written by the server only).
    if new.status not in ('ai_draft', 'draft') or (new.status = 'ai_draft' and (select auth.uid()) is not null and not v_server) then
      raise exception 'A new quote starts as a draft' using errcode = 'check_violation';
    end if;
    if new.source = 'buy_online' and not v_server then
      raise exception 'Only the buy-online step creates a buy-online quote' using errcode = 'insufficient_privilege';
    end if;
    new.approved_by := null; new.approved_at := null; new.sent_at := null;
    new.accepted_by := null; new.accepted_at := null; new.declined_at := null;
    return new;
  end if;

  new.updated_at := now();
  if new.org_id is distinct from old.org_id or new.source is distinct from old.source
     or new.created_by is distinct from old.created_by then
    raise exception 'A quote''s company and source never change' using errcode = 'check_violation';
  end if;

  -- Content may change only while the quote is a draft.
  if old.status not in ('ai_draft', 'draft')
     and (new.title, new.scope, new.deposit_percent, new.contract_template_key, new.valid_until, new.currency)
         is distinct from
         (old.title, old.scope, old.deposit_percent, old.contract_template_key, old.valid_until, old.currency) then
    raise exception 'This quote is locked: reopen it as a draft to change it' using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status then
    v_ok := case
      -- The team takes over an AI draft.
      when old.status = 'ai_draft' and new.status = 'draft'
        then private.has_permission('quotes.draft', new.org_id)
      -- Approve: admins and superadmins only.
      when old.status in ('ai_draft', 'draft') and new.status = 'approved'
        then private.has_permission('quotes.approve_send', new.org_id)
      -- Reopen an approved quote before it is sent.
      when old.status = 'approved' and new.status = 'draft'
        then private.has_permission('quotes.draft', new.org_id)
      -- Send: admins and superadmins only.
      when old.status = 'approved' and new.status = 'sent'
        then private.has_permission('quotes.approve_send', new.org_id)
      -- The Owner's answer: only through public.accept_quote / decline_quote.
      when old.status = 'sent' and new.status in ('accepted', 'declined')
        then v_server
      -- Bought online: accepted straight away by the buy-online step.
      when old.status = 'draft' and new.status = 'accepted' and old.source = 'buy_online'
        then v_server
      when old.status = 'sent' and new.status = 'expired'
        then v_server or private.has_permission('quotes.approve_send', new.org_id)
      -- Withdraw: drafts by quotes.draft; approved or sent by quotes.approve_send.
      when old.status in ('ai_draft', 'draft') and new.status = 'void'
        then private.has_permission('quotes.draft', new.org_id)
      when old.status in ('approved', 'sent') and new.status = 'void'
        then private.has_permission('quotes.approve_send', new.org_id)
      else false
    end;
    if not coalesce(v_ok, false) then
      raise exception 'Not allowed to move this quote from % to %', old.status, new.status
        using errcode = 'insufficient_privilege';
    end if;

    -- The rule from the Build spec: no approval while a quoted line has no
    -- price, and nothing to approve without lines.
    if new.status = 'approved' then
      if not exists (select 1 from public.quote_items i where i.quote_id = new.id) then
        raise exception 'A quote needs at least one line before it is approved' using errcode = 'check_violation';
      end if;
      if exists (select 1 from public.quote_items i where i.quote_id = new.id and i.unit_price_cents is null) then
        raise exception 'Every quoted line needs a price before the quote is approved' using errcode = 'check_violation';
      end if;
      new.approved_by := (select auth.uid());
      new.approved_at := now();
    elsif new.status = 'draft' then
      new.approved_by := null;
      new.approved_at := null;
    elsif new.status = 'sent' then
      new.sent_at := now();
    elsif new.status = 'accepted' then
      new.accepted_by := (select auth.uid());
      new.accepted_at := now();
      new.sent_at := coalesce(old.sent_at, now());
    elsif new.status = 'declined' then
      new.declined_at := now();
    end if;
  else
    -- Fields only the status moves above may set.
    if (new.approved_by, new.approved_at, new.sent_at, new.accepted_by, new.accepted_at, new.declined_at)
       is distinct from
       (old.approved_by, old.approved_at, old.sent_at, old.accepted_by, old.accepted_at, old.declined_at) then
      raise exception 'These fields are set by the status steps only' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end;
$$;
create trigger quote_guard before insert or update on public.quotes
  for each row execute function private.quote_guard();

-- Lines: copy the offer's pricing, fill a listed price, refuse an AI price
-- on a quoted line, and change lines only while the quote is a draft.
create function private.quote_item_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes%rowtype;
  v_offer public.offers%rowtype;
begin
  select * into v_quote from public.quotes q
   where q.id = case when tg_op = 'DELETE' then old.quote_id else new.quote_id end;
  if found and v_quote.status not in ('ai_draft', 'draft') and not private.agreements_server() then
    raise exception 'This quote is locked: reopen it as a draft to change its lines' using errcode = 'check_violation';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.quote_id is distinct from old.quote_id or new.org_id is distinct from old.org_id) then
    raise exception 'A line stays on its quote' using errcode = 'check_violation';
  end if;

  select * into v_offer from public.offers o where o.id = new.offer_id;
  new.pricing := v_offer.pricing;
  if v_offer.pricing = 'listed' and new.unit_price_cents is null then
    new.unit_price_cents := public.offer_current_price_cents(v_offer);
  end if;
  if v_offer.pricing = 'quoted' and v_quote.status = 'ai_draft' and new.unit_price_cents is not null then
    raise exception 'An AI draft never carries a price for a quoted offer' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger quote_item_guard before insert or update or delete on public.quote_items
  for each row execute function private.quote_item_guard();

-- Keeps quotes.total_cents equal to the sum of its lines (an empty price
-- counts as 0 until the team prices the line).
create function private.quote_total() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote uuid := case when tg_op = 'DELETE' then old.quote_id else new.quote_id end;
begin
  update public.quotes q
     set total_cents = coalesce((select sum(i.quantity::bigint * coalesce(i.unit_price_cents, 0))
                                   from public.quote_items i where i.quote_id = v_quote), 0)
   where q.id = v_quote;
  return null;
end;
$$;
create trigger quote_total after insert or update or delete on public.quote_items
  for each row execute function private.quote_total();

-- ---------------------------------------------------------------------
-- 3. Contracts, signatures and the signing trail
--    contracts:        Read: Org. Write: Server (functions below).
--    signatures:       Read: Org. Insert: Server. Never edited.
--    signature_events: Read: Org. Insert: Server. Never edited.
-- ---------------------------------------------------------------------
create table public.contracts (
  id                 uuid primary key default gen_random_uuid(),
  -- The company (also lets the API join the company name). Never deleted
  -- while an agreement exists.
  org_id             uuid not null references public.organizations (id) on delete restrict,
  quote_id           uuid not null,
  -- The exact template version used, so the source of the wording is known.
  template_id        uuid not null references public.contract_templates (id) on delete restrict,
  template_key       text not null,
  template_version   integer not null,
  title              text not null check (length(title) between 1 and 200),
  -- The frozen text: the template with the quote merged in.
  body               text not null check (length(body) between 1 and 200000),
  -- SHA-256 of body (UTF-8), in hex. The database checks it on the way in.
  sha256             text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- Status list: awaiting_signature, signed, void (replaced by a newer
  -- contract before it was signed; superseded_by points at it).
  status             text not null default 'awaiting_signature'
                     check (status in ('awaiting_signature', 'signed', 'void')),
  superseded_by      uuid references public.contracts (id) on delete restrict,
  signed_at          timestamptz,
  -- The signed PDF, stored like every other file (files table + bucket).
  signed_pdf_file_id uuid references public.files (id) on delete restrict,
  created_at         timestamptz not null default now(),
  unique (id, org_id),
  foreign key (quote_id, org_id) references public.quotes (id, org_id) on delete restrict,
  check ((status = 'signed') = (signed_at is not null))
);
create index contracts_org_idx   on public.contracts (org_id, created_at desc);
create index contracts_quote_idx on public.contracts (quote_id);
create index contracts_template_idx on public.contracts (template_id);
create index contracts_pdf_idx on public.contracts (signed_pdf_file_id);
create index contracts_superseded_idx on public.contracts (superseded_by);
-- One live (not void) contract per quote.
create unique index contracts_one_live_per_quote on public.contracts (quote_id) where status <> 'void';

-- A contract's text and fingerprint are frozen from the moment it is made.
-- The only changes ever allowed: awaiting_signature -> signed (once) or
-- -> void (replaced), and attaching the signed PDF once. Nobody deletes one.
create function private.contract_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('app.retention_delete', true) = 'on' then
      return old;
    end if;
    raise exception 'contracts can never be deleted' using errcode = 'insufficient_privilege';
  end if;
  if (new.org_id, new.quote_id, new.template_id, new.template_key, new.template_version,
      new.title, new.body, new.sha256, new.created_at)
     is distinct from
     (old.org_id, old.quote_id, old.template_id, old.template_key, old.template_version,
      old.title, old.body, old.sha256, old.created_at) then
    raise exception 'A contract''s text is frozen: make a new contract instead' using errcode = 'insufficient_privilege';
  end if;
  if new.status is distinct from old.status
     and not (old.status = 'awaiting_signature' and new.status in ('signed', 'void')) then
    raise exception 'A signed or void contract never changes status' using errcode = 'insufficient_privilege';
  end if;
  if new.signed_at is distinct from old.signed_at and old.signed_at is not null then
    raise exception 'The signing time never changes' using errcode = 'insufficient_privilege';
  end if;
  if new.signed_pdf_file_id is distinct from old.signed_pdf_file_id
     and (old.signed_pdf_file_id is not null or new.status <> 'signed') then
    raise exception 'The signed PDF is attached once, after signing' using errcode = 'insufficient_privilege';
  end if;
  if new.superseded_by is distinct from old.superseded_by and (old.superseded_by is not null or new.status <> 'void') then
    raise exception 'Only a replaced contract points at its replacement' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger contract_guard before update or delete on public.contracts
  for each row execute function private.contract_guard();
create trigger contract_no_truncate before truncate on public.contracts
  for each statement execute function private.never_edited();

create table public.signatures (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null,
  contract_id     uuid not null,
  signer_id       uuid references auth.users (id) on delete set null,
  -- Kept as text so the record still names the person if the account goes.
  signer_email    text,
  -- typed: the person typed their name; drawn: they also drew a mark.
  method          text not null check (method in ('typed', 'drawn')),
  -- The full name the person typed (always required, also under a drawing).
  typed_name      text not null check (length(typed_name) between 2 and 120),
  -- The drawn mark as a PNG data URL ("data:image/png;base64,...").
  drawn_png       text check (drawn_png is null or (drawn_png like 'data:image/png;base64,%' and length(drawn_png) <= 300000)),
  -- Which wording of the electronic-signature consent they agreed to.
  consent_version text not null check (consent_version ~ '^[a-z0-9.-]{1,40}$'),
  -- The fingerprint of the exact text signed (a copy of contracts.sha256).
  contract_sha256 text not null check (contract_sha256 ~ '^[0-9a-f]{64}$'),
  signed_at       timestamptz not null default now(),
  ip              inet,
  ip_source       text check (ip_source in ('portal_signed', 'edge', 'reported')),
  user_agent      text check (length(user_agent) <= 400),
  foreign key (contract_id, org_id) references public.contracts (id, org_id) on delete restrict,
  check ((method = 'drawn') = (drawn_png is not null))
);
create index signatures_org_idx      on public.signatures (org_id);
create index signatures_contract_idx on public.signatures (contract_id);
create index signatures_signer_idx   on public.signatures (signer_id);

create table public.signature_events (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null,
  contract_id     uuid not null,
  event           text not null check (event in ('sent', 'viewed', 'consented', 'signed', 'downloaded')),
  -- Who: a person, or nobody for the server (the "sent" step).
  actor_id        uuid references auth.users (id) on delete set null,
  actor_email     text,
  consent_version text check (consent_version ~ '^[a-z0-9.-]{1,40}$'),
  at              timestamptz not null default clock_timestamp(),
  ip              inet,
  ip_source       text check (ip_source in ('portal_signed', 'edge', 'reported')),
  user_agent      text check (length(user_agent) <= 400),
  foreign key (contract_id, org_id) references public.contracts (id, org_id) on delete restrict
);
create index signature_events_org_idx      on public.signature_events (org_id);
create index signature_events_contract_idx on public.signature_events (contract_id, at);
create index signature_events_actor_idx    on public.signature_events (actor_id);

-- Never edited (only the retention job may remove rows, like the audit log).
create trigger never_edited_update before update or delete on public.signatures
  for each row execute function private.never_edited();
create trigger never_edited_truncate before truncate on public.signatures
  for each statement execute function private.never_edited();
create trigger never_edited_update before update or delete on public.signature_events
  for each row execute function private.never_edited();
create trigger never_edited_truncate before truncate on public.signature_events
  for each statement execute function private.never_edited();

-- Adds one event to a contract's trail, with the person's address (and where
-- it came from) and device. Used only by the functions below.
create function private.add_signature_event(p_contract public.contracts, p_event text, p_consent text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_addr record;
begin
  select * into v_addr from private.client_address();
  insert into public.signature_events
    (org_id, contract_id, event, actor_id, actor_email, consent_version, ip, ip_source, user_agent)
  values
    (p_contract.org_id, p_contract.id, p_event, (select auth.uid()),
     case when (select auth.uid()) is not null then (select auth.jwt() ->> 'email') end,
     p_consent, v_addr.ip, v_addr.source, left(private.request_header('user-agent'), 400));
end;
$$;
revoke all on function private.add_signature_event(public.contracts, text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. The "Server" steps, as functions. Each checks its own permission
--    first. The ones a person triggers run with that person's session, so
--    the address and device recorded are theirs.
-- ---------------------------------------------------------------------

-- The Owner accepts a sent quote.
create function public.accept_quote(p_quote uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes%rowtype;
begin
  select * into v_quote from public.quotes where id = p_quote for update;
  if not found or (select private.viewing_org()) is not null
     or not private.owner_can('quotes.accept', v_quote.org_id) then
    raise exception 'Not allowed to accept this quote' using errcode = 'insufficient_privilege';
  end if;
  if v_quote.status <> 'sent' or (v_quote.valid_until is not null and v_quote.valid_until < current_date) then
    raise exception 'This quote is not open for acceptance' using errcode = 'check_violation';
  end if;
  perform set_config('app.agreements_server', 'on', true);
  update public.quotes set status = 'accepted' where id = p_quote;
  perform set_config('app.agreements_server', 'off', true);
end;
$$;

-- The Owner declines a sent quote.
create function public.decline_quote(p_quote uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes%rowtype;
begin
  select * into v_quote from public.quotes where id = p_quote for update;
  if not found or (select private.viewing_org()) is not null
     or not private.owner_can('quotes.accept', v_quote.org_id) then
    raise exception 'Not allowed to decline this quote' using errcode = 'insufficient_privilege';
  end if;
  if v_quote.status <> 'sent' then
    raise exception 'This quote is not open for an answer' using errcode = 'check_violation';
  end if;
  perform set_config('app.agreements_server', 'on', true);
  update public.quotes set status = 'declined' where id = p_quote;
  perform set_config('app.agreements_server', 'off', true);
end;
$$;

-- "Buy online" for a GrokBot Command Center plan (Build spec flow 2, part
-- B, step 2): the Owner picks an offer marked buy_online; this creates a
-- quote with its one listed line at the price in force, already accepted
-- (a superadmin approved the price and wording when marking it buy_online).
-- Returns the quote id. Asking again while that purchase is still unsigned
-- returns the same quote instead of making a second one.
create function public.start_online_purchase(p_org uuid, p_offer_key text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_offer public.offers%rowtype;
  v_quote uuid;
begin
  if (select private.viewing_org()) is not null
     or not private.has_permission('offers.buy', p_org)
     or not private.owner_can('contracts.sign', p_org) then
    raise exception 'Only the company''s Owner can buy online' using errcode = 'insufficient_privilege';
  end if;
  select * into v_offer from public.offers
   where key = p_offer_key and active and buy_online and pricing = 'listed' and contract_template_key is not null;
  if not found or not exists (select 1 from public.contract_templates t
                               where t.key = v_offer.contract_template_key and t.status = 'active') then
    raise exception 'This offer cannot be bought online' using errcode = 'check_violation';
  end if;

  -- The same purchase still waiting for its signature: reuse it.
  select q.id into v_quote
    from public.quotes q
    join public.quote_items i on i.quote_id = q.id
   where q.org_id = p_org and q.source = 'buy_online' and q.status = 'accepted' and i.offer_id = v_offer.id
     and not exists (select 1 from public.contracts c where c.quote_id = q.id and c.status = 'signed')
   order by q.created_at desc
   limit 1;
  if v_quote is not null then
    return v_quote;
  end if;

  perform set_config('app.agreements_server', 'on', true);
  insert into public.quotes (org_id, status, source, title, scope, deposit_percent, contract_template_key)
  values (p_org, 'draft', 'buy_online', v_offer.name, v_offer.description, v_offer.deposit_percent,
          v_offer.contract_template_key)
  returning id into v_quote;
  -- Empty price: the line trigger fills in the catalog price in force.
  insert into public.quote_items (org_id, quote_id, offer_id, description, quantity, position)
  values (p_org, v_quote, v_offer.id, v_offer.name, 1, 0);
  update public.quotes set status = 'accepted' where id = v_quote;
  perform set_config('app.agreements_server', 'off', true);
  return v_quote;
end;
$$;

-- Server only (the secret key): store a contract built from an accepted
-- quote. Our server merges the template (src/lib/agreements/merge.ts) and
-- sends the text with its SHA-256; the database checks the fingerprint
-- itself. An unsigned contract for the same quote is replaced (void, with
-- a pointer to the new one); a signed one is never replaced.
create function public.server_create_contract(
  p_quote uuid, p_template uuid, p_title text, p_body text, p_sha256 text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote    public.quotes%rowtype;
  v_template public.contract_templates%rowtype;
  v_contract public.contracts%rowtype;
begin
  select * into v_quote from public.quotes where id = p_quote for update;
  if not found or v_quote.status <> 'accepted' then
    raise exception 'A contract is built only from an accepted quote' using errcode = 'check_violation';
  end if;
  select * into v_template from public.contract_templates where id = p_template;
  if not found or v_template.status <> 'active' or v_template.key <> v_quote.contract_template_key then
    raise exception 'Use the active version of the quote''s agreement' using errcode = 'check_violation';
  end if;
  if p_sha256 is distinct from encode(sha256(convert_to(p_body, 'UTF8')), 'hex') then
    raise exception 'The fingerprint does not match the text' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.contracts c where c.quote_id = p_quote and c.status = 'signed') then
    raise exception 'This quote''s agreement is already signed' using errcode = 'check_violation';
  end if;

  -- Free the "one live contract per quote" slot, then point the old one at
  -- the new one.
  update public.contracts set status = 'void'
   where quote_id = p_quote and status = 'awaiting_signature';

  insert into public.contracts (org_id, quote_id, template_id, template_key, template_version, title, body, sha256)
  values (v_quote.org_id, p_quote, v_template.id, v_template.key, v_template.version, p_title, p_body, p_sha256)
  returning * into v_contract;

  update public.contracts set superseded_by = v_contract.id
   where quote_id = p_quote and status = 'void' and superseded_by is null;

  -- The first line of the trail: the agreement was sent to the client.
  perform private.add_signature_event(v_contract, 'sent');
  return v_contract.id;
end;
$$;

-- A client opened the agreement. Recorded once per person and contract, and
-- only for the client's own people (not the team, not while viewing as).
create function public.record_contract_view(p_contract uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
begin
  select * into v_contract from public.contracts where id = p_contract;
  if not found or (select private.viewing_org()) is not null or (select private.is_staff()) then
    return;
  end if;
  if not exists (select 1 from public.org_members m
                  where m.org_id = v_contract.org_id and m.user_id = (select auth.uid()) and m.status = 'active') then
    return;
  end if;
  if exists (select 1 from public.signature_events e
              where e.contract_id = p_contract and e.event = 'viewed' and e.actor_id = (select auth.uid())) then
    return;
  end if;
  perform private.add_signature_event(v_contract, 'viewed');
end;
$$;

-- The Owner signs. In one step: records the consent to sign electronically,
-- the signature (typed name, optional drawn mark, consent version, time,
-- IP address, device and the fingerprint signed), the "signed" event, and
-- marks the contract signed. Returns the signature id.
create function public.sign_contract(
  p_contract uuid, p_consent_version text, p_method text, p_typed_name text, p_drawn_png text default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
  v_addr     record;
  v_id       uuid;
  v_name     text := btrim(coalesce(p_typed_name, ''));
begin
  -- Lock the contract so two signatures cannot race.
  select * into v_contract from public.contracts where id = p_contract for update;
  if not found or (select private.viewing_org()) is not null
     or not private.owner_can('contracts.sign', v_contract.org_id) then
    raise exception 'Not allowed to sign this agreement' using errcode = 'insufficient_privilege';
  end if;
  if v_contract.status <> 'awaiting_signature' then
    raise exception 'This agreement is not waiting for a signature' using errcode = 'check_violation';
  end if;
  if p_method not in ('typed', 'drawn') or length(v_name) < 2
     or (p_method = 'drawn') <> (p_drawn_png is not null)
     or coalesce(p_consent_version, '') !~ '^[a-z0-9.-]{1,40}$' then
    raise exception 'A signature needs consent, a typed name, and a drawing only when drawn' using errcode = 'check_violation';
  end if;

  perform private.add_signature_event(v_contract, 'consented', p_consent_version);

  select * into v_addr from private.client_address();
  insert into public.signatures
    (org_id, contract_id, signer_id, signer_email, method, typed_name, drawn_png, consent_version,
     contract_sha256, ip, ip_source, user_agent)
  values
    (v_contract.org_id, p_contract, (select auth.uid()), (select auth.jwt() ->> 'email'), p_method, v_name,
     p_drawn_png, p_consent_version, v_contract.sha256, v_addr.ip, v_addr.source,
     left(private.request_header('user-agent'), 400))
  returning id into v_id;

  perform private.add_signature_event(v_contract, 'signed', p_consent_version);
  update public.contracts set status = 'signed', signed_at = now() where id = p_contract;
  return v_id;
end;
$$;

-- Server only: record the signed PDF our server made and stored in the
-- "org-files" bucket, as a row in files (so it shows on the Files screen)
-- and on the contract. Returns the file id.
create function public.server_attach_signed_pdf(
  p_contract uuid, p_path text, p_name text, p_sha256 text, p_size bigint
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
  v_file     uuid;
begin
  select * into v_contract from public.contracts where id = p_contract for update;
  if not found or v_contract.status <> 'signed' or v_contract.signed_pdf_file_id is not null then
    raise exception 'Only a signed agreement without a PDF gets one' using errcode = 'check_violation';
  end if;
  insert into public.files (org_id, name, size_bytes, mime_type, sha256, storage_path, uploaded_by)
  values (v_contract.org_id, p_name, p_size, 'application/pdf', p_sha256, p_path, null)
  returning id into v_file;
  update public.contracts set signed_pdf_file_id = v_file where id = p_contract;
  return v_file;
end;
$$;

-- Download the signed PDF: answers only for someone who may read the
-- contract (the "Org" rule; staff after two-factor), records "downloaded"
-- in the trail (not while viewing as a client) and returns where the file
-- is. No row = not found or not allowed (the same answer).
create function public.contract_pdf_download(p_contract uuid)
returns table (storage_path text, name text)
language plpgsql security definer set search_path = ''
as $$
declare
  v_contract public.contracts%rowtype;
  v_file     public.files%rowtype;
begin
  select * into v_contract from public.contracts c where c.id = p_contract;
  if not found or v_contract.signed_pdf_file_id is null
     or ((select private.is_staff()) and not (select private.is_aal2()))
     or not (v_contract.org_id in (select private.my_org_ids()) or (select private.is_admin())) then
    return;
  end if;
  select * into v_file from public.files f where f.id = v_contract.signed_pdf_file_id;
  if (select private.viewing_org()) is null then
    perform private.add_signature_event(v_contract, 'downloaded');
  end if;
  perform private.write_audit('contracts.download', v_contract.org_id, 'contracts', p_contract::text,
    'Downloaded a signed agreement', jsonb_build_object('file_id', v_file.id));
  return query select v_file.storage_path, v_file.name;
end;
$$;

-- Who may call which function. (Supabase lets everyone call a new public
-- function unless told not to.)
revoke all on function public.accept_quote(uuid), public.decline_quote(uuid),
  public.start_online_purchase(uuid, text), public.record_contract_view(uuid),
  public.sign_contract(uuid, text, text, text, text), public.contract_pdf_download(uuid),
  public.server_create_contract(uuid, uuid, text, text, text),
  public.server_attach_signed_pdf(uuid, text, text, text, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.accept_quote(uuid), public.decline_quote(uuid),
  public.start_online_purchase(uuid, text), public.record_contract_view(uuid),
  public.sign_contract(uuid, text, text, text, text), public.contract_pdf_download(uuid)
  to authenticated;
grant execute on function public.server_create_contract(uuid, uuid, text, text, text),
  public.server_attach_signed_pdf(uuid, text, text, text, bigint)
  to service_role;

-- ---------------------------------------------------------------------
-- 5. Rights: grant only what each table needs.
-- ---------------------------------------------------------------------
revoke all on public.contract_templates, public.quotes, public.quote_items, public.contracts,
  public.signatures, public.signature_events
  from public, anon, authenticated, service_role;

grant select, delete on public.contract_templates to authenticated;
grant insert (key, title, body), update (title, body, status) on public.contract_templates to authenticated;

grant select on public.quotes to authenticated;
grant insert (org_id, status, title, scope, deposit_percent, contract_template_key, valid_until),
      update (status, title, scope, deposit_percent, contract_template_key, valid_until)
  on public.quotes to authenticated;
grant select, delete on public.quote_items to authenticated;
grant insert (org_id, quote_id, offer_id, description, quantity, unit_price_cents, position),
      update (offer_id, description, quantity, unit_price_cents, position)
  on public.quote_items to authenticated;

-- Contracts, signatures and the trail: read only. The functions above write.
grant select on public.contracts, public.signatures, public.signature_events to authenticated;

-- The server's secret key reads everything here (to build contracts, make
-- the PDF and send it) and writes nothing directly.
grant select on public.contract_templates, public.quotes, public.quote_items, public.contracts,
  public.signatures, public.signature_events to service_role;

-- ---------------------------------------------------------------------
-- 6. Row-level security policies
-- ---------------------------------------------------------------------
alter table public.contract_templates enable row level security;
alter table public.quotes             enable row level security;
alter table public.quote_items        enable row level security;
alter table public.contracts          enable row level security;
alter table public.signatures         enable row level security;
alter table public.signature_events   enable row level security;

-- Templates: the team reads; content.manage writes.
create policy "contract_templates: team reads" on public.contract_templates for select to authenticated
  using ((select private.is_staff()));
create policy "contract_templates: add" on public.contract_templates for insert to authenticated
  with check ((select private.has_permission('content.manage', null)));
create policy "contract_templates: change" on public.contract_templates for update to authenticated
  using ((select private.has_permission('content.manage', null)))
  with check ((select private.has_permission('content.manage', null)));
create policy "contract_templates: remove" on public.contract_templates for delete to authenticated
  using ((select private.has_permission('content.manage', null)));

-- Quotes: staff who reach the company always; the company's people once it
-- has been sent (sent_at is set when it is sent, or bought online).
create policy "quotes: read" on public.quotes for select to authenticated
  using (
    (org_id in (select private.my_org_ids()) or (select private.is_admin()))
    and ((select private.is_staff()) or sent_at is not null)
  );
create policy "quotes: add" on public.quotes for insert to authenticated
  with check (created_by = (select auth.uid()) and private.has_permission('quotes.draft', org_id));
create policy "quotes: change" on public.quotes for update to authenticated
  using (private.has_permission('quotes.draft', org_id))
  with check (private.has_permission('quotes.draft', org_id));

-- Lines: the same reading rule as their quote; quotes.draft writes.
create policy "quote_items: read" on public.quote_items for select to authenticated
  using (
    (org_id in (select private.my_org_ids()) or (select private.is_admin()))
    and ((select private.is_staff())
         or exists (select 1 from public.quotes q where q.id = quote_items.quote_id and q.sent_at is not null))
  );
create policy "quote_items: add" on public.quote_items for insert to authenticated
  with check (private.has_permission('quotes.draft', org_id));
create policy "quote_items: change" on public.quote_items for update to authenticated
  using (private.has_permission('quotes.draft', org_id))
  with check (private.has_permission('quotes.draft', org_id));
create policy "quote_items: remove" on public.quote_items for delete to authenticated
  using (private.has_permission('quotes.draft', org_id));

-- Contracts, signatures, events: "Org" reads. No write policy at all.
do $$
declare t text;
begin
  foreach t in array array['contracts', 'signatures', 'signature_events']
  loop
    execute format(
      'create policy "%1$s: read" on public.%1$I for select to authenticated
         using (org_id in (select private.my_org_ids()) or (select private.is_admin()))', t);
  end loop;
end $$;

-- Both safety locks on every table in this file.
do $$
declare t text;
begin
  foreach t in array array['contract_templates', 'quotes', 'quote_items', 'contracts',
    'signatures', 'signature_events']
  loop
    execute format(
      'create policy "%1$s: staff need two-factor" on public.%1$I as restrictive for all
         to authenticated
         using (not (select private.is_staff()) or (select private.is_aal2()))
         with check (not (select private.is_staff()) or (select private.is_aal2()))', t);
    execute format('create policy "%1$s: read-only while viewing as (insert)" on public.%1$I
      as restrictive for insert to authenticated
      with check ((select private.viewing_org()) is null)', t);
    execute format('create policy "%1$s: read-only while viewing as (update)" on public.%1$I
      as restrictive for update to authenticated
      using ((select private.viewing_org()) is null)', t);
    execute format('create policy "%1$s: read-only while viewing as (delete)" on public.%1$I
      as restrictive for delete to authenticated
      using ((select private.viewing_org()) is null)', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 7. Audit: every change writes an entry. Personal and free-text columns
--    show "[redacted]" in the 7-year log (the rows themselves keep them).
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['contract_templates', 'quotes', 'quote_items', 'contracts',
    'signatures', 'signature_events']
  loop
    execute format('create trigger audit after insert or update or delete on public.%I
      for each row execute function private.audit_row_change()', t);
  end loop;
end $$;

insert into private.audit_redacted_columns (table_name, column_name) values
  ('contract_templates', 'body'),
  ('quotes', 'title'),               -- can name the client's people or project
  ('quotes', 'scope'),
  ('quote_items', 'description'),
  ('contracts', 'body'),
  ('signatures', 'signer_email'),
  ('signatures', 'typed_name'),
  ('signatures', 'drawn_png'),
  ('signatures', 'ip'),
  ('signatures', 'user_agent'),
  ('signature_events', 'actor_email'),
  ('signature_events', 'ip'),
  ('signature_events', 'user_agent');

-- ---------------------------------------------------------------------
-- 8. The two starting agreements (DRAFT: an attorney reviews both before
--    real clients sign them; docs/review/agreements.md lists every legal
--    choice made in them). Plain English on purpose.
-- ---------------------------------------------------------------------
insert into public.contract_templates (key, title, body, status, activated_at) values
('gcc_standard', 'GrokBot Command Center Agreement (DRAFT – needs attorney review)', $tpl$GROKBOT COMMAND CENTER AGREEMENT
DRAFT – needs attorney review before use with real clients.

This agreement is between {{provider_name}} ("MioDio", "we", "us") and {{client_company}} ("you"). It starts on {{effective_date}}. Reference: {{quote_reference}}.

1. WHAT YOU ARE BUYING
{{quote_title}}

{{scope}}

Price:
{{line_items}}

Total price: {{total}} (US dollars).

2. HOW YOU PAY
- A deposit of {{deposit_percent}}% ({{deposit_amount}}) is invoiced when you sign. We start work once the deposit has arrived. A bank transfer can take a few business days to clear.
- The balance of {{balance_amount}} is invoiced when we tell you the setup is done and hand it over. Each invoice is due within 14 days.
- You pay in the MioDio client portal, by bank transfer (ACH) or card. Sales tax is added only where the law requires it.
- If an invoice is more than 30 days late, we may pause work and support until it is paid.

3. WHAT WE DO
- We set up your GrokBot Command Center: your AI agent bots with their instructions, skills and routines, as described above.
- We do the work with reasonable skill and care, and keep you informed in the portal.
- We hand it over with a short walk-through.

4. WHAT YOU DO
- You give us the access, information and decisions we need, on time. A delay on your side moves our dates by the same time.
- You pay for outside services the setup uses, such as AI model usage, software subscriptions and hosting, unless the price above includes them.
- You use the bots lawfully, and you check important results before relying on them. AI can make mistakes.

5. CHANGES
Work that is not described above is quoted separately. It starts only after you accept that quote in the portal.

6. WHO OWNS WHAT
- Once you have paid in full, you own what we make only for you: your bots' settings, instructions, prompts and the documents we write for you.
- We keep our general tools, templates, methods and code that we use for many clients ("MioDio materials"). You get a permanent, non-exclusive right to use the MioDio materials that are part of what we deliver, for your own business. You may not resell them.
- Outside software and AI services stay under their owners' terms.
- We may say that you are a client (your company name only) unless you tell us not to.

7. CONFIDENTIALITY
Each of us keeps the other's non-public business information confidential, uses it only for this agreement, and protects it with reasonable care. This does not cover information that is public, that the other side already knew, that it develops on its own, or that the law requires it to share (with notice first where allowed). This duty lasts for 3 years after the agreement ends, and for as long as it stays secret for trade secrets and saved logins.

8. CANCELLING AND REFUNDS
- You can cancel at any time by telling us in writing (a message in the portal or an email counts).
- If you cancel before we start work, we refund the deposit, less any outside costs we already paid for you.
- Once work has started, the deposit is not refundable, because it pays for setup time already booked and used. You owe nothing more unless we have already handed the setup over.
- If we cannot deliver what is described above, we refund what you paid for the part we did not deliver.
- Either of us may end this agreement if the other seriously breaks it and does not fix it within 15 days of written notice. We may also end it if an invoice is unpaid 30 days after a reminder.

9. OUR PROMISE AND ITS LIMITS
For 30 days after hand-off, we fix for free anything we set up that does not work as described. Apart from that, the work is provided as it is. We do not promise any particular business result, and we are not responsible for changes that outside AI or software providers make to their services.

10. LIMIT OF LIABILITY
- Neither of us is responsible to the other for indirect or consequential losses, such as lost profits, lost revenue or lost data, even if warned they could happen.
- Our total responsibility under this agreement is limited to the amount you paid us under it in the 12 months before the claim.
- These limits do not apply to fraud, wilful misconduct, or anything the law does not allow to be limited.

11. SIGNING ELECTRONICALLY
We both agree that signing this agreement electronically in the MioDio portal is as binding as signing on paper. The signing record attached to it lists each step with its time.

12. GENERAL
- Florida law governs this agreement. Any dispute goes to the state or federal courts located in Florida, and we both accept those courts.
- This agreement, with the price above, is the whole agreement about this work. A change counts only if both of us accept it in writing (accepting a new quote in the portal counts).
- If a court finds one part unenforceable, the rest still applies.
- We are independent businesses. Neither of us can make promises for the other.
- Neither of us may transfer this agreement without the other's written consent, except as part of selling the whole business.
- Notices go to the email addresses in the portal.$tpl$, 'active', now()),
('services_general', 'Services Agreement (DRAFT – needs attorney review)', $tpl$SERVICES AGREEMENT
DRAFT – needs attorney review before use with real clients.

This agreement is between {{provider_name}} ("MioDio", "we", "us") and {{client_company}} ("you"). It starts on {{effective_date}}. Reference: {{quote_reference}}.

1. THE WORK
{{quote_title}}

{{scope}}

Price:
{{line_items}}

Total price: {{total}} (US dollars).

2. HOW YOU PAY
- A deposit of {{deposit_percent}}% ({{deposit_amount}}) is invoiced when you sign. We start work once the deposit has arrived. A bank transfer can take a few business days to clear.
- The balance of {{balance_amount}} is invoiced in parts as we complete the milestones in the scope above. When the scope names no milestones, it is invoiced at hand-off. Each invoice is due within 14 days.
- You pay in the MioDio client portal, by bank transfer (ACH) or card. Sales tax is added only where the law requires it.
- If an invoice is more than 30 days late, we may pause work until it is paid. The dates move by the same time.

3. HOW WE WORK TOGETHER
- We do the work with reasonable skill and care, and post progress, questions and items to approve in the portal.
- You give us the access, information, content and decisions we need, on time. A delay on your side moves our dates by the same time.
- When we ask you to approve a milestone, you approve it or tell us what does not match the scope within 5 business days. If you do neither, the milestone counts as approved.
- You pay for outside services the work uses, such as AI model usage, software subscriptions and hosting, unless the price above includes them.
- AI can make mistakes. You check important results before relying on them.

4. CHANGES
Work that is not described above is quoted separately. It starts only after you accept that quote in the portal, and it may move the dates.

5. WHO OWNS WHAT
- Once you have paid in full, you own what we make only for you: the custom code, settings, prompts, designs and documents of this work. We hand over the source code of custom software at that point.
- We keep our general tools, libraries, templates, methods and code that we use for many clients ("MioDio materials"). You get a permanent, non-exclusive right to use the MioDio materials that are part of what we deliver, for your own business. You may not resell them.
- Open-source and outside software stay under their own licences.
- We may say that you are a client (your company name only) unless you tell us not to.

6. CONFIDENTIALITY
Each of us keeps the other's non-public business information confidential, uses it only for this agreement, and protects it with reasonable care. This does not cover information that is public, that the other side already knew, that it develops on its own, or that the law requires it to share (with notice first where allowed). This duty lasts for 3 years after the agreement ends, and for as long as it stays secret for trade secrets and saved logins.

7. CANCELLING AND REFUNDS
- You can cancel at any time by telling us in writing (a message in the portal or an email counts).
- If you cancel before we start work, we refund the deposit, less any outside costs we already paid for you.
- If you cancel after work has started, you pay for the work done up to that day: completed milestones in full, and the milestone in progress in proportion to the work done on it, plus outside costs already paid. The deposit counts toward that amount. If the deposit is more than that amount, we refund the difference.
- If we cannot deliver what is described above, we refund what you paid for the part we did not deliver.
- Either of us may end this agreement if the other seriously breaks it and does not fix it within 15 days of written notice. We may also end it if an invoice is unpaid 30 days after a reminder.

8. OUR PROMISE AND ITS LIMITS
For 30 days after each milestone is approved, we fix for free anything in it that does not work as described in the scope. Apart from that, the work is provided as it is. We do not promise any particular business result, and we are not responsible for changes that outside AI or software providers make to their services. Ongoing care is a separate monthly care plan.

9. LIMIT OF LIABILITY
- Neither of us is responsible to the other for indirect or consequential losses, such as lost profits, lost revenue or lost data, even if warned they could happen.
- Our total responsibility under this agreement is limited to the amount you paid us under it in the 12 months before the claim.
- These limits do not apply to fraud, wilful misconduct, or anything the law does not allow to be limited.

10. SIGNING ELECTRONICALLY
We both agree that signing this agreement electronically in the MioDio portal is as binding as signing on paper. The signing record attached to it lists each step with its time.

11. GENERAL
- Florida law governs this agreement. Any dispute goes to the state or federal courts located in Florida, and we both accept those courts.
- This agreement, with the scope and price above, is the whole agreement about this work. A change counts only if both of us accept it in writing (accepting a new quote in the portal counts).
- If a court finds one part unenforceable, the rest still applies.
- We are independent businesses. Neither of us can make promises for the other.
- Neither of us may transfer this agreement without the other's written consent, except as part of selling the whole business.
- Notices go to the email addresses in the portal.$tpl$, 'active', now());

-- Both GrokBot Command Center plans are sold online with the standard agreement.
update public.offers set contract_template_key = 'gcc_standard' where key in ('gcc_starter', 'gcc_full');
