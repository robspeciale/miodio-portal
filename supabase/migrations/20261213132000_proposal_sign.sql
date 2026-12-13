-- =====================================================================
-- Proposals, step 3: agree, review and sign on the link page.
--
-- What this file adds, in plain words:
--   1. quotes.client_entity: the client's entity type and state (for
--      example "a Florida limited liability company"), a blank in the NDA.
--   2. MioDio's countersignature: Rob adopts a picture of his signature
--      once (with a written adoption statement). Issuing a real proposal
--      stamps the adopted signature on it; a test proposal may go out
--      without one (the page then shows a SAMPLE placeholder).
--   3. Issuing also needs what the NDA needs: the signer's title, the
--      client's entity type, address and the purpose.
--   4. On the link page the signer first agrees to use electronic records
--      ("Before you sign"), then signs. public.proposal_sign() does in one
--      step: accepts the quote, stores the signed text (Proposal + NDA +
--      Terms + acceptance) as its agreement, the signature (typed in a
--      style, drawn or uploaded), the boxes ticked, and the trail.
--   5. Signatures may now be "uploaded", and a typed signature may carry
--      the picture of the name in its handwriting style.
-- Like step 2, these functions are for the server's secret key only.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Entity type and state
-- ---------------------------------------------------------------------
alter table public.quotes
  add column client_entity text check (length(client_entity) between 1 and 200);
grant insert (client_entity), update (client_entity) on public.quotes to authenticated;
insert into private.audit_redacted_columns (table_name, column_name) values ('quotes', 'client_entity');

-- ---------------------------------------------------------------------
-- 2. MioDio's countersignature
--    Every adoption is kept (never edited); the newest one is used.
-- ---------------------------------------------------------------------
create table public.countersignatures (
  id            uuid primary key default gen_random_uuid(),
  -- The picture, as a PNG data URL.
  image_png     text not null check (image_png like 'data:image/png;base64,%' and length(image_png) <= 600000),
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- The statement the superadmin agreed to (it names the date).
  adoption_text text not null check (length(adoption_text) between 20 and 1000),
  adopted_by    uuid references auth.users (id) on delete set null,
  adopted_at    timestamptz not null default now()
);
alter table public.countersignatures enable row level security;
revoke all on public.countersignatures from public, anon, authenticated, service_role;
grant select on public.countersignatures to authenticated, service_role;
create trigger never_edited_update before update or delete on public.countersignatures
  for each row execute function private.never_edited();
create trigger audit_row_change after insert or update or delete on public.countersignatures
  for each row execute function private.audit_row_change();
insert into private.audit_redacted_columns (table_name, column_name) values
  ('countersignatures', 'image_png'), ('countersignatures', 'adoption_text');

-- The team (after two-factor) may look at it; the safety locks as usual.
create policy "countersignatures: staff read" on public.countersignatures for select to authenticated
  using ((select private.is_staff()));
create policy "countersignatures: staff need two-factor" on public.countersignatures as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "countersignatures: read-only while viewing as (insert)" on public.countersignatures
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "countersignatures: read-only while viewing as (update)" on public.countersignatures
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "countersignatures: read-only while viewing as (delete)" on public.countersignatures
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- A superadmin adopts a new countersignature. Returns its id.
create function public.adopt_countersignature(p_image_png text, p_adoption_text text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if (select private.staff_role()) is distinct from 'superadmin' or not (select private.is_aal2())
     or (select private.viewing_org()) is not null then
    raise exception 'Only a superadmin adopts the countersignature' using errcode = 'insufficient_privilege';
  end if;
  if p_image_png is null or p_image_png not like 'data:image/png;base64,%' or length(p_image_png) > 600000 then
    raise exception 'The signature must be a PNG picture' using errcode = 'check_violation';
  end if;
  insert into public.countersignatures (image_png, sha256, adoption_text, adopted_by)
    values (p_image_png, encode(sha256(convert_to(p_image_png, 'UTF8')), 'hex'), p_adoption_text, (select auth.uid()))
    returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.adopt_countersignature(text, text) from public, anon, service_role;
grant execute on function public.adopt_countersignature(text, text) to authenticated;

-- Which countersignature a proposal carries, and when it was applied.
alter table public.quotes
  add column countersignature_id uuid references public.countersignatures (id) on delete restrict,
  add column countersigned_at    timestamptz;

-- ---------------------------------------------------------------------
-- 3. The lock now covers client_entity too
-- ---------------------------------------------------------------------
create or replace function private.quote_proposal_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.proposal_number is distinct from old.proposal_number then
    raise exception 'A proposal number never changes' using errcode = 'check_violation';
  end if;

  -- Approving a quote with no expiry date: 30 days from today.
  if old.status in ('ai_draft', 'draft') and new.status = 'approved' and new.valid_until is null then
    new.valid_until := current_date + 30;
  end if;

  -- A test proposal is accepted only through its proposal link.
  if new.is_test and old.status = 'sent' and new.status = 'accepted'
     and coalesce(current_setting('app.proposal_flow', true), '') <> 'on' then
    raise exception 'A test proposal is accepted only through its proposal link' using errcode = 'check_violation';
  end if;

  -- The countersignature is stamped only by issue_proposal().
  if (new.countersignature_id, new.countersigned_at) is distinct from (old.countersignature_id, old.countersigned_at)
     and coalesce(current_setting('app.proposal_flow', true), '') <> 'on' then
    raise exception 'The countersignature is applied only when a proposal is issued' using errcode = 'check_violation';
  end if;

  -- Same rule as the rest of the quote: content changes only as a draft.
  if old.status not in ('ai_draft', 'draft')
     and (new.purpose, new.deliverables, new.timeline, new.signer_name, new.signer_email, new.signer_title,
          new.client_legal_name, new.client_address, new.client_entity, new.allow_pay_in_full, new.is_test)
         is distinct from
         (old.purpose, old.deliverables, old.timeline, old.signer_name, old.signer_email, old.signer_title,
          old.client_legal_name, old.client_address, old.client_entity, old.allow_pay_in_full, old.is_test) then
    raise exception 'This quote is locked: reopen it as a draft to change it' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Issuing: the NDA's blanks, and the countersignature
-- ---------------------------------------------------------------------
create or replace function public.issue_proposal(p_quote uuid, p_code_hash text, p_code_sealed jsonb, p_vault_key text)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote   public.quotes%rowtype;
  v_counter uuid;
begin
  select * into v_quote from public.quotes where id = p_quote for update;
  if not found or (select private.viewing_org()) is not null
     or not private.has_permission('quotes.approve_send', v_quote.org_id) then
    raise exception 'Not allowed to issue this proposal' using errcode = 'insufficient_privilege';
  end if;
  if v_quote.status <> 'approved' then
    raise exception 'Approve the quote before issuing it' using errcode = 'check_violation';
  end if;
  if v_quote.signer_name is null or v_quote.signer_email is null or v_quote.client_legal_name is null then
    raise exception 'A proposal needs the signer''s name and email and the client''s legal name' using errcode = 'check_violation';
  end if;
  if v_quote.signer_title is null or v_quote.client_entity is null or v_quote.client_address is null
     or coalesce(btrim(v_quote.purpose), '') = '' then
    raise exception 'The NDA needs the signer''s title, the client''s entity type, address and the purpose' using errcode = 'check_violation';
  end if;
  if v_quote.valid_until is not null and v_quote.valid_until < current_date then
    raise exception 'This proposal''s expiry date has passed: reopen it and set a new one' using errcode = 'check_violation';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' or p_vault_key is null or p_vault_key !~ '^[0-9a-f]{64}$'
     or jsonb_typeof(p_code_sealed) is distinct from 'object' then
    raise exception 'The proposal link is not valid' using errcode = 'check_violation';
  end if;

  -- MioDio signs first, at issue, with the newest adopted signature. A
  -- real proposal needs one; a test proposal may go out with a placeholder.
  select id into v_counter from public.countersignatures order by adopted_at desc limit 1;
  if v_counter is null and not v_quote.is_test then
    raise exception 'Adopt MioDio''s countersignature before issuing a real proposal' using errcode = 'check_violation';
  end if;

  update public.quotes set status = 'sent' where id = p_quote;
  perform set_config('app.proposal_flow', 'on', true);
  update public.quotes set countersignature_id = v_counter, countersigned_at = now() where id = p_quote;
  perform set_config('app.proposal_flow', 'off', true);
  insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key, issued_by)
    values (p_quote, v_quote.org_id, p_code_hash, p_code_sealed, p_vault_key, (select auth.uid()));
  return v_quote.proposal_number;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. The link page's evidence: consent on the session, more trail events
-- ---------------------------------------------------------------------
alter table public.proposal_sessions
  add column consent_version text check (consent_version ~ '^[a-z0-9.-]{1,40}$'),
  add column consented_at    timestamptz;

alter table public.proposal_events drop constraint proposal_events_event_check;
alter table public.proposal_events add constraint proposal_events_event_check
  check (event in ('opened', 'code_sent', 'code_failed', 'code_verified', 'consented', 'nda_read', 'terms_opened', 'signed'));

-- Signatures: "uploaded" joins typed and drawn; a typed signature may carry
-- the picture of the name in the style picked (typed_style).
alter table public.signatures drop constraint signatures_method_check;
alter table public.signatures add constraint signatures_method_check check (method in ('typed', 'drawn', 'uploaded'));
alter table public.signatures drop constraint signatures_check;
alter table public.signatures add constraint signatures_check
  check (method = 'typed' or drawn_png is not null);
alter table public.signatures
  add column typed_style text check (typed_style in ('classic', 'flowing', 'brush', 'light')),
  -- What the signer ticked, when, and the versions and fingerprints of each
  -- document, as one small record (the link flow only).
  add column checks      jsonb check (checks is null or jsonb_typeof(checks) = 'object');

-- The session still open for this link and browser, or nothing.
create function private.proposal_session(p_link_hash text, p_token_hash text) returns public.proposal_sessions
language sql stable security definer set search_path = ''
as $$
  select s.* from public.proposal_sessions s
   where s.token_hash = p_token_hash and s.expires_at > now()
     and s.quote_id = (private.open_proposal(p_link_hash)).id
$$;

-- The signer agrees to use electronic records. Returns true when recorded.
create function public.proposal_consent(p_link_hash text, p_token_hash text, p_version text, p_ip inet, p_user_agent text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_session public.proposal_sessions;
  v_org     uuid;
begin
  if coalesce(p_version, '') !~ '^[a-z0-9.-]{1,40}$' then
    raise exception 'Bad version' using errcode = 'invalid_parameter_value';
  end if;
  v_session := private.proposal_session(p_link_hash, p_token_hash);
  if v_session.token_hash is null then
    return false;
  end if;
  update public.proposal_sessions set consent_version = p_version, consented_at = now()
   where token_hash = v_session.token_hash;
  select org_id into v_org from public.quotes where id = v_session.quote_id;
  insert into public.proposal_events (quote_id, org_id, event, ip, user_agent)
    values (v_session.quote_id, v_org, 'consented', p_ip, left(p_user_agent, 500));
  return true;
end;
$$;

-- A small event from the page (the NDA was read to its end, the Terms
-- link was opened). Ignored without a session.
create function public.proposal_note(p_link_hash text, p_token_hash text, p_event text, p_ip inet, p_user_agent text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_session public.proposal_sessions;
begin
  if p_event not in ('nda_read', 'terms_opened') then
    raise exception 'Bad event' using errcode = 'invalid_parameter_value';
  end if;
  v_session := private.proposal_session(p_link_hash, p_token_hash);
  if v_session.token_hash is null then
    return;
  end if;
  insert into public.proposal_events (quote_id, org_id, event, ip, user_agent)
    select v_session.quote_id, q.org_id, p_event, p_ip, left(p_user_agent, 500) from public.quotes q where q.id = v_session.quote_id;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Signing from the link
--    The server builds the signed text (src/lib/agreements/proposal-docs.ts)
--    and sends it with its SHA-256; the database checks the fingerprint,
--    the session, the consent and the quote, then records everything.
--    Returns the new agreement's id.
-- ---------------------------------------------------------------------
create function public.proposal_sign(
  p_link_hash text, p_token_hash text,
  p_title text, p_body text, p_sha256 text,
  p_method text, p_typed_name text, p_typed_style text, p_image_png text,
  p_checks jsonb, p_ip inet, p_user_agent text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_session  public.proposal_sessions;
  v_quote    public.quotes%rowtype;
  v_template public.contract_templates%rowtype;
  v_contract uuid;
  v_name     text := btrim(coalesce(p_typed_name, ''));
  v_ua       text := left(p_user_agent, 400);
begin
  v_session := private.proposal_session(p_link_hash, p_token_hash);
  if v_session.token_hash is null then
    raise exception 'This proposal is not available' using errcode = 'no_data_found';
  end if;
  if v_session.consented_at is null then
    raise exception 'Agree to use electronic records first' using errcode = 'check_violation';
  end if;
  select * into v_quote from public.quotes where id = v_session.quote_id for update;
  if v_quote.status <> 'sent' then
    raise exception 'This proposal is not open for signing' using errcode = 'check_violation';
  end if;
  if p_sha256 is distinct from encode(sha256(convert_to(p_body, 'UTF8')), 'hex') then
    raise exception 'The fingerprint does not match the text' using errcode = 'check_violation';
  end if;
  if p_method not in ('typed', 'drawn', 'uploaded') or length(v_name) < 2 or length(v_name) > 120
     or (p_method <> 'typed' and p_image_png is null)
     or (p_image_png is not null and (p_image_png not like 'data:image/png;base64,%' or length(p_image_png) > 300000))
     or (p_method = 'typed' and coalesce(p_typed_style, '') not in ('classic', 'flowing', 'brush', 'light'))
     or jsonb_typeof(p_checks) is distinct from 'object'
     or (p_checks ->> 'nda') is distinct from 'true' or (p_checks ->> 'terms') is distinct from 'true' then
    raise exception 'A signature needs both boxes ticked, a name, and a picture when drawn or uploaded'
      using errcode = 'check_violation';
  end if;
  select * into v_template from public.contract_templates where key = 'miodio_proposal' and status = 'active';
  if not found then
    raise exception 'The proposal agreement is not set up' using errcode = 'check_violation';
  end if;

  -- Accept the quote (the one-link flow may also accept a test proposal).
  perform set_config('app.agreements_server', 'on', true);
  perform set_config('app.proposal_flow', 'on', true);
  update public.quotes set status = 'accepted' where id = v_quote.id;
  perform set_config('app.proposal_flow', 'off', true);
  perform set_config('app.agreements_server', 'off', true);

  -- The agreement: the exact text signed, already signed.
  insert into public.contracts (org_id, quote_id, template_id, template_key, template_version, title, body, sha256,
                                status, signed_at)
  values (v_quote.org_id, v_quote.id, v_template.id, v_template.key, v_template.version, p_title, p_body, p_sha256,
          'signed', now())
  returning id into v_contract;

  insert into public.signatures
    (org_id, contract_id, signer_id, signer_email, method, typed_name, drawn_png, typed_style, consent_version,
     contract_sha256, ip, ip_source, user_agent, checks)
  values
    (v_quote.org_id, v_contract, null, v_quote.signer_email, p_method, v_name, p_image_png,
     case when p_method = 'typed' then p_typed_style end, v_session.consent_version,
     p_sha256, p_ip, 'edge', v_ua, p_checks);

  -- The agreement's trail, as for any other signing.
  insert into public.signature_events (org_id, contract_id, event, actor_email, consent_version, at, ip, ip_source, user_agent)
  values
    (v_quote.org_id, v_contract, 'sent', null, null, coalesce(v_quote.countersigned_at, v_quote.sent_at, now()), null, null, null),
    (v_quote.org_id, v_contract, 'consented', v_quote.signer_email, v_session.consent_version, v_session.consented_at, p_ip, 'edge', v_ua),
    (v_quote.org_id, v_contract, 'signed', v_quote.signer_email, v_session.consent_version, clock_timestamp(), p_ip, 'edge', v_ua);

  insert into public.proposal_events (quote_id, org_id, event, ip, user_agent)
    values (v_quote.id, v_quote.org_id, 'signed', p_ip, left(p_user_agent, 500));
  return v_contract;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.proposal_consent(text, text, text, inet, text)',
    'public.proposal_note(text, text, text, inet, text)',
    'public.proposal_sign(text, text, text, text, text, text, text, text, text, jsonb, inet, text)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
revoke all on function private.proposal_session(text, text) from public, anon, authenticated, service_role;

-- What the link page needs to know about this browser's session: which
-- proposal, whether "Before you sign" is done, and whether it is signed
-- (a signed proposal stays open to its signer, for payment next).
create function public.proposal_session_state(p_link_hash text, p_token_hash text)
returns table (quote_id uuid, consented boolean, signed boolean)
language sql stable security definer set search_path = ''
as $$
  select s.quote_id, s.consented_at is not null, q.status = 'accepted'
    from public.proposal_sessions s
    join public.proposal_links l on l.quote_id = s.quote_id
    join public.quotes q on q.id = s.quote_id
   where l.code_hash = p_link_hash and s.token_hash = p_token_hash and s.expires_at > now()
     and (q.status = 'accepted' or (q.status = 'sent' and (q.valid_until is null or q.valid_until >= current_date)))
$$;
revoke all on function public.proposal_session_state(text, text) from public, anon, authenticated;
grant execute on function public.proposal_session_state(text, text) to service_role;

-- ---------------------------------------------------------------------
-- 7. The agreement record for link-signed proposals. Its text is built per
--    proposal (Proposal + NDA + Terms + acceptance); this row only names it.
-- ---------------------------------------------------------------------
insert into public.contract_templates (key, title, body, status, activated_at) values
('miodio_proposal', 'MioDio Proposal, Mutual NDA and Terms of Service',
 'Built for each proposal on its link page: the Proposal, the MioDio Mutual Non-Disclosure Agreement and the MioDio Terms of Service, signed together with one electronic signature (src/lib/agreements/proposal-docs.ts).',
 'active', now());
