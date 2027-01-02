# Review: one-link proposal signing (attorney)

What a client signs on the proposal link page (`/o/<code>`), and what to check.

- **Before you sign** (E-SIGN consumer disclosure): wording in
  `src/lib/agreements/proposal-docs.ts` (`disclosureSections`,
  `CONSENT_STATEMENT`), version `erd-2026-12-11`. Check paper-copy and
  withdrawal wording.
- **Nondisclosure Agreement** (`proposal-docs/nda-template.ts`, version 2.0)
  and **Terms of Service** (`proposal-docs/terms-of-service.ts`, Version 2.0):
  version 1 was copied word for word from miodio-sign; version 2.0 adds the
  wording from the launch answers of 2027-01-02. A draft until Rob approves it.
  Set both dates in `proposal-docs.ts` on the publishing day. Any change needs
  a new version string.
- **One signature** covers the Proposal, the NDA (Exhibit A) and the Terms
  (Exhibit B). The NDA takes effect on signing, whether or not the client pays.
- **Countersignature**: a superadmin adopts an image once (Team > Quotes >
  Countersignature) with an adoption statement; it is applied to each real
  proposal when issued. Test proposals may go out with a SAMPLE mark.
- **Card surcharge** (card price = (ACH + $0.30) / 0.971): Rob says already
  checked; confirm state rules where clients are.
- **Sealed PDF** (step 4): the signed PDF (Proposal + NDA + Terms, both
  signatures, signing record) is sealed with a PAdES signature using a
  self-made MioDio certificate, plus an RFC 3161 timestamp from DigiCert,
  Sectigo or GlobalSign (free public services). Readers show "unchanged"
  but "identity unknown" until a trusted certificate is bought
  (`SEAL_P12_BASE64` + `SEAL_P12_PASSWORD`). `SEAL_TIMESTAMP_URL` can set
  other services or `off`. Anyone can check a copy at `/verify`.
- **Paying** (step 5): after signing, the same page offers the deposit
  (the quote's deposit percent), or paying in full when the quote allows,
  by bank (ACH, no fee) or card (with the card fee above), through Stripe
  Checkout. The balance is paid later from the same link; nothing is ever
  charged automatically. Prices are worked out by the database from the
  saved quote. Test proposals can only be paid with Stripe test keys.
  Stripe setup: the webhook endpoint must also send
  `checkout.session.async_payment_succeeded` and
  `checkout.session.async_payment_failed` (bank payments clear days later).
- **After payment** (step 6): no Stripe invoices (Rob, 2026-12-14, to avoid
  Stripe's invoice fees). The portal keeps its own paid record of each
  payment (Billing shows it; number MD-<proposal>-<n>), with the quote's
  lines at their share and the card fee as its own line (never earns a
  referral reward). A lead company becomes a client, the CRM deal is marked
  won, the referral reward is worked out, and the signer is invited as an
  Owner. Strategy Session checkouts also stopped asking Stripe for an
  invoice. Stripe's receipt email needs Settings > Customer emails >
  "Successful payments" on (live mode).

## pay.miodiollc.com (step 7)

Proposal links open on pay.miodiollc.com. It is the portal app itself, added
as a second address on the portal's Vercel project. src/lib/pay-host.ts
decides what each address serves:

- pay.miodiollc.com serves only `/o/<code>` (the link page and its sealed
  PDF), `/verify` and `/terms`, plus files such as icons. Any other page or
  API call there is redirected (308) to the same path on the portal.
- On the portal's own address, a `/o/<code>` link is redirected to the pay
  address, but only when `PAY_URL` is set (so preview copies keep working).
- When `PAY_URL` and `PORTAL_URL` are the same address (the test site), nothing
  is split.

Setup at launch, on the live portal's Vercel project:

1. Settings > Domains: add `pay.miodiollc.com` next to `app.miodiollc.com`.
2. At the DNS host for miodiollc.com: one CNAME record, name `pay`, value
   as Vercel shows it (usually `cname.vercel-dns.com`).
3. Environment variables: `PAY_URL=https://pay.miodiollc.com` and
   `PORTAL_URL=https://app.miodiollc.com`, then redeploy.
4. Supabase Auth: nothing to add. The client never signs in on the pay
   address; the one-time code is the portal's own, not a Supabase sign-in.

The test site sets `PAY_URL` to its own address (scripts/setup-staging.ts),
so links made there open there.
