-- Typed signatures: six clearly different handwriting styles (Rob,
-- 2026-12-20: the first four looked too alike).
--   classic   Great Vibes           formal script
--   autograph Mr Dafoe              bold, fast autograph
--   quick     Nothing You Could Do  quick pen print
--   neat      Caveat                neat marker print
--   fine      Herr Von Muellerhoff  fine-nib slanted signature
--   ink       Homemade Apple        real ink, loose cursive
-- New signatures may use only these six. Rows already signed keep their
-- old style names (flowing, brush, light), so the table still allows them.

alter table public.signatures drop constraint if exists signatures_typed_style_check;
alter table public.signatures add constraint signatures_typed_style_check
  check (typed_style in ('classic', 'autograph', 'quick', 'neat', 'fine', 'ink', 'flowing', 'brush', 'light'));

-- proposal_sign: the same function, with the new list of styles.
-- (create or replace keeps its grants: service_role only.)
create or replace function public.proposal_sign(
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
     or (p_method = 'typed' and coalesce(p_typed_style, '') not in ('classic', 'autograph', 'quick', 'neat', 'fine', 'ink'))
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
