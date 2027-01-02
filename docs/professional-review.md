# Items for professional review

The portal is being built without an attorney or accountant for now. Each choice
below was made by the build team's best judgment and must be reviewed before or
soon after real clients use the feature. Add to this list whenever a legal, tax
or compliance choice is made.

| # | Area | Choice made | Reviewer | Status |
|---|------|-------------|----------|--------|
| 1 | Data access | Team members can view a client's data only through the permission rules in `supabase/migrations/*_permission_core.sql`; every view-as session and credential reveal is logged and visible to the client's Owner. | Attorney | To review |
| 2 | Records | The audit log is kept 7 years and can never be edited. Other client data is kept 2 years after work ends. | Attorney, accountant | To review |
| 3 | Sales tax | Invoices carry no sales tax at launch; Stripe Tax can be switched on later. | Accountant | To review |
| 4 | Audit log contents | Fixed in `supabase/migrations/20261208000700_audit_privacy_and_ip.sql`. A row-change entry now keeps only the names of the changed columns and their before/after values, except personal or free-text columns, which show "[redacted]": every such column of every table is listed in `private.audit_redacted_columns`, and any column named like email, phone, ip, user_agent, transcript, body, content, note, answers or address is hidden too. Ids, statuses, dates, amounts and flags stay readable. Server events (`log_audit_event`) get the same name rule on their details. Still kept 7 years on purpose, for review: the actor's own email, IP address and device on each entry, the staff member's reason for a view-as session, and the item title in "Approved: <title>" summaries. Proved by `tests/db/audit-privacy.test.ts`. | Attorney | Fixed, to review |
| 5 | Approval evidence | Fixed in the same migration. One helper, `private.client_address()`, records the address and how far it can be trusted: `portal_signed` (our server passes the address Vercel saw, which Vercel overwrites so a browser cannot fake it, with a keyed signature only our server and the database know), `edge` (the address that connected to Supabase's Cloudflare edge: right for requests made straight from the browser, Vercel's address for requests made by our server; Supabase does not document it as a promise) or `reported` (the first `x-forwarded-for` entry, which a browser can fake; used only when nothing better exists). The source is stored with each approval decision and audit entry. Needs the signing key set in Supabase Vault and Vercel, and the approval server action to send the signed header (`src/lib/supabase/client-ip.ts`). | Attorney | Fixed in the database; server step to do, then review |
| 6 | Client two-factor | Clients who turn on two-factor are asked for the code at sign-in, but the database does not yet require it for their data (only for staff). An organization-level "require two-factor" setting comes later. | Attorney | To review |

## Stage 2 (money, agreements, AI)

Stage 2 choices are listed in the files below, one row per choice. All are
"To review" until the attorney or accountant signs off:

- [docs/review/billing.md](review/billing.md): sales tax off at launch and the
  switch that turns it on, refunds, the Strategy Session credit, payment holds,
  the bank-transfer (ACH) mandate wording, failed payments, offline payments,
  invoice terms.
- [docs/review/agreements.md](review/agreements.md): the two DRAFT contract
  templates (MioDio Command Center standard agreement, general services
  agreement), the e-signature consent disclosure (ESIGN/UETA), what a
  signature records, governing law (Florida), the company's legal name.
- [docs/review/ai.md](review/ai.md): what client data the AI may read,
  provider data terms, cost records and alerts.
- [docs/review/assistant.md](review/assistant.md) and
  [docs/review/intake.md](review/intake.md): what the AI Assistant and the
  site chat may say, handoffs, and what the session brief holds.
- [docs/review/newwork.md](review/newwork.md): the new-work interview (no
  prices shown), AI scope wording, the deposit share on AI-drafted quotes.
- [docs/review/toolkit.md](review/toolkit.md): newsletter consent (CAN-SPAM,
  pre-checked box in the US only), the mailing address the owner must enter,
  affiliate-link disclosure, wiping consent proof at unsubscribe.
- [docs/review/referrals.md](review/referrals.md): referral terms, credit with
  no cash value, its tax treatment, the 30-day hold, self-referral rules.
- [docs/review/report.md](review/report.md): how the monthly value report
  states hours saved and dollar value, and its email treatment.
- [docs/review/proposal-sign.md](review/proposal-sign.md): the one-link
  proposal page: e-records disclosure, the Nondisclosure Agreement and Terms of
  Service (version 2.0, from the launch answers), one signature for all three,
  the adopted countersignature, the card surcharge.
