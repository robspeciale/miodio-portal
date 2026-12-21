-- =====================================================================
-- One-link proposals, step 4: the sealed PDF and the Verify page.
--
-- After a client signs on /o/<code>, the server makes the signed PDF
-- (Proposal + NDA + Terms + signing record), seals it with MioDio's own
-- document-seal key (a PAdES signature: any PDF reader then shows whether
-- the file was changed), asks an outside time-stamping service (RFC 3161)
-- to stamp the seal, stores the file and emails it.
--
--   1. seal_keys        MioDio's seal key: the self-made certificate and the
--                       private key sealed with the vault's public key.
--                       Server only, never edited (a new key retires the
--                       old one; files sealed before still verify, because
--                       each carries its own certificate).
--   2. contract_seals   what each sealed PDF carries: the certificate's
--                       fingerprint and the outside timestamp, if one came.
--                       Server only writes it; never edited.
--   3. server_attach_sealed_pdf()  attaches the PDF and its seal facts.
--   4. verify_document()           the Verify page's lookup by SHA-256.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. seal_keys
-- ---------------------------------------------------------------------
create table public.seal_keys (
  id               uuid primary key default gen_random_uuid(),
  -- The certificate (PEM) and its SHA-256 fingerprint (hex, no colons).
  certificate_pem  text not null check (length(certificate_pem) between 100 and 20000),
  cert_sha256      text not null unique check (cert_sha256 ~ '^[0-9a-f]{64}$'),
  -- The private key (PEM), sealed with the vault's public key
  -- (src/lib/crypto/seal.ts), and the fingerprint of the key that sealed it.
  private_key_sealed jsonb not null,
  vault_key        text not null check (vault_key ~ '^[0-9a-f]{64}$'),
  created_at       timestamptz not null default now(),
  retired_at       timestamptz
);
-- At most one key in use at a time: two first seals at once cannot both add one.
create unique index seal_keys_one_active on public.seal_keys ((true)) where retired_at is null;
alter table public.seal_keys enable row level security;
revoke all on public.seal_keys from public, anon, authenticated, service_role;
grant select, insert on public.seal_keys to service_role;

-- Never edited or deleted (retiring a key comes with a later migration if needed).
create trigger seal_keys_never_edited before update or delete on public.seal_keys
  for each row execute function private.never_edited();
create trigger seal_keys_no_truncate before truncate on public.seal_keys
  for each statement execute function private.never_edited();
create trigger audit after insert or update or delete on public.seal_keys
  for each row execute function private.audit_row_change();
insert into private.audit_redacted_columns (table_name, column_name) values
  ('seal_keys', 'private_key_sealed'),
  ('seal_keys', 'vault_key'),
  ('seal_keys', 'certificate_pem');

create policy "seal_keys: staff need two-factor" on public.seal_keys as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "seal_keys: read-only while viewing as (insert)" on public.seal_keys
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "seal_keys: read-only while viewing as (update)" on public.seal_keys
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "seal_keys: read-only while viewing as (delete)" on public.seal_keys
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- ---------------------------------------------------------------------
-- 2. contract_seals
-- ---------------------------------------------------------------------
create table public.contract_seals (
  contract_id         uuid primary key references public.contracts (id) on delete cascade,
  org_id              uuid not null references public.organizations (id) on delete cascade,
  -- The seal certificate's SHA-256 (hex), as printed on the signing record.
  cert_sha256         text not null check (cert_sha256 ~ '^[0-9a-f]{64}$'),
  sealed_at           timestamptz not null default now(),
  -- The outside timestamp: when the service says it saw the seal, and who
  -- the service is (the name in its certificate). Null when no service
  -- answered (the file is still sealed, just without the outside time).
  timestamp_at        timestamptz,
  timestamp_authority text check (length(timestamp_authority) <= 300),
  check ((timestamp_at is null) = (timestamp_authority is null))
);
create index contract_seals_org_idx on public.contract_seals (org_id);
alter table public.contract_seals enable row level security;
revoke all on public.contract_seals from public, anon, authenticated, service_role;
grant select on public.contract_seals to authenticated, service_role;

create trigger contract_seals_never_edited before update or delete on public.contract_seals
  for each row execute function private.never_edited();
create trigger contract_seals_no_truncate before truncate on public.contract_seals
  for each statement execute function private.never_edited();
create trigger audit after insert or update or delete on public.contract_seals
  for each row execute function private.audit_row_change();

-- Read: whoever may read the contract (the same "Org" rule as contracts).
create policy "contract_seals: read with the contract" on public.contract_seals for select
  to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id));
create policy "contract_seals: staff need two-factor" on public.contract_seals as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "contract_seals: read-only while viewing as (insert)" on public.contract_seals
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "contract_seals: read-only while viewing as (update)" on public.contract_seals
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "contract_seals: read-only while viewing as (delete)" on public.contract_seals
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- ---------------------------------------------------------------------
-- 3. Attach a sealed PDF (server only): the file, then its seal facts.
-- ---------------------------------------------------------------------
create function public.server_attach_sealed_pdf(
  p_contract uuid, p_path text, p_name text, p_sha256 text, p_size bigint,
  p_cert_sha256 text, p_timestamp_at timestamptz, p_timestamp_authority text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_file uuid;
  v_org  uuid;
begin
  v_file := public.server_attach_signed_pdf(p_contract, p_path, p_name, p_sha256, p_size);
  select org_id into v_org from public.contracts where id = p_contract;
  insert into public.contract_seals (contract_id, org_id, cert_sha256, timestamp_at, timestamp_authority)
  values (p_contract, v_org, p_cert_sha256, p_timestamp_at, p_timestamp_authority);
  return v_file;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. The Verify page's lookup (server only, rate-limited by the caller).
-- Only someone who already holds the exact file can know its SHA-256, so
-- the answer may describe the agreement; anything else gets no row.
-- ---------------------------------------------------------------------
create function public.verify_document(p_sha256 text)
returns table (
  title text, client_company text, signer_name text, signed_at timestamptz,
  sealed_at timestamptz, timestamp_at timestamptz, timestamp_authority text, cert_sha256 text
)
language sql stable security definer set search_path = ''
as $$
  select c.title, o.name, s.typed_name, c.signed_at,
         cs.sealed_at, cs.timestamp_at, cs.timestamp_authority, cs.cert_sha256
    from public.files f
    join public.contracts c on c.signed_pdf_file_id = f.id and c.status = 'signed'
    join public.organizations o on o.id = c.org_id
    left join public.contract_seals cs on cs.contract_id = c.id
    left join lateral (
      select typed_name from public.signatures where contract_id = c.id order by signed_at desc limit 1
    ) s on true
   where p_sha256 ~ '^[0-9a-f]{64}$' and f.sha256 = p_sha256
   limit 1;
$$;

revoke all on function public.server_attach_sealed_pdf(uuid, text, text, text, bigint, text, timestamptz, text),
  public.verify_document(text)
  from public, anon, authenticated, service_role;
grant execute on function public.server_attach_sealed_pdf(uuid, text, text, text, bigint, text, timestamptz, text),
  public.verify_document(text)
  to service_role;
