# Review: one-link proposal signing (attorney)

What a client signs on the proposal link page (`/o/<code>`), and what to check.

- **Before you sign** (E-SIGN consumer disclosure): wording in
  `src/lib/agreements/proposal-docs.ts` (`disclosureSections`,
  `CONSENT_STATEMENT`), version `erd-2026-12-11`. Check paper-copy and
  withdrawal wording.
- **Mutual NDA** (`proposal-docs/nda-template.ts`, version 2026-12-10) and
  **Terms of Service** (`proposal-docs/terms-of-service.ts`, effective
  December 1, 2026): copied word for word from miodio-sign. Rob says these
  were already checked. Any change needs a new version string.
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
