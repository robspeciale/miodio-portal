# Security review, stage 3 (December 13, 2026)

What was reviewed: the whole portal as it stands on the stage 3 branch. That covers all 38 migrations,
read from a database built from them so the grants, policies and functions were checked as they really
are. It also covers every route handler under `src/app`, every server action, the webhooks, cron jobs,
public capture routes, vault, view-as, the AI features, email rendering, the CSP and the proxy.

How to read this: each finding has a severity, where it is, how someone could abuse it, and the fix.
"Fixed" findings have a test that fails without the fix. "Open" findings are recommendations for the owner.

## Summary

| Id | Severity | Finding | Status |
| --- | --- | --- | --- |
| H-1 | High | A manager or admin could make themselves Owner of a client company, and a membership row could be re-pointed | Fixed (migration `20261213108000_security_review.sql`) |
| M-1 | Medium | An admin could rename superadmin-only settings away, reverting payout and retention rules to defaults | Fixed (same migration) |
| L-1 | Low | Emails and sign-in links build the portal address from the request's `Origin`/`Host` headers | Open |
| L-2 | Low | An Owner can add any existing account to their company by its id, without that person agreeing | Open |
| L-3 | Low | Server-only checks on W-9 and vault input can be skipped by calling the database function directly | Open |
| L-4 | Low | Public help API (`/api/help`) has no rate limit | Open |
| L-5 | Low | Pages whose address ends in an image extension skip the proxy (no CSP header) | Open |
| L-6 | Low | `/partner/bank` is a GET that creates a Stripe recipient | Open |
| L-7 | Low | Automation run reports use a bearer token, not signed requests as the spec says | Open |
| L-8 | Low | A client user who later gets a staff invitation keeps their client membership | Open |
| I-1 | Info | The vault's private key is in the main app's environment, not only in a reveal function | Note for the owner |

No critical findings.

## Fixed

### H-1 (High): a team member could become a client's Owner

**Where.** `public.org_members` (migration `20261208000100_permission_core.sql`). Signed-in users have INSERT and UPDATE on every column. The policy allows anyone with `org.manage_members` for that company. Managers hold that key for the clients they are assigned to, and admins hold it for every client. `public.accept_invitation` does the same insert for an invitation.

**Abuse.** `private.my_roles` gives a person every role they hold: their team role *and* their role in `org_members`. A manager could run `insert into org_members (org_id, user_id, role) values (<client>, <me>, 'owner')` with their own session, or invite their own email as Owner and accept. From then on they hold the client's Owner rights. They could sign agreements (`sign_contract`), accept quotes, pay with the client's saved card, choose cash or credit for the client's referral rewards, and buy online, all recorded as the client. They would also keep seeing the company after they are unassigned. An Owner could also update `user_id` or `org_id` on an existing row and re-point a membership.

**Fix.** Migration `20261213108000_security_review.sql`:
- A `before insert or update` trigger (`private.org_members_no_staff`) refuses an *active* membership for anyone who is an active team member. It runs whoever writes the row: a person, an invitation, or the server.
- Signed-in users may now update only `role` and `status` on `org_members`, never `user_id` or `org_id`.

Tests: `tests/db/security-review.test.ts` ("H-1"). They cover a manager or admin adding themselves, an Owner adding a team member, a manager's self-invitation, re-pointing a row, and the normal Owner flows that must still work.

### M-1 (Medium): admins could undo superadmin-only settings

**Where.** `public.settings`. Admins hold `settings.manage` and had UPDATE on every column. The guards that keep `referrals`, `retention`, `billing` and `sales_tax_enabled` superadmin-only check only the new key.

**Abuse.** `update settings set key = 'x' where key = 'referrals'` passed every guard. Once the row is renamed, the portal falls back to its built-in defaults. For example, a payout approval limit the superadmins had lowered goes back to $500, and hold days and reward reservations change. Retention pause and batch settings, and billing settings, could be knocked out the same way.

**Fix.** The same migration lets signed-in users update only `value`. The key and description can no longer change through the API. Tests: `tests/db/security-review.test.ts` ("M-1").

## Open (recommendations)

### L-1: portal address taken from request headers
`siteOrigin()` in `src/lib/auth/actions.ts` and `src/lib/invitations/actions.ts` uses the request's `Origin`, or else `Host`. The capture routes use `new URL(request.url).origin` for links in emails. On Vercel the host can only be one of the project's own domains, and Supabase only redirects to its allow-list, so the risk is small. **Recommend:** use `PORTAL_URL` (as `portalUrl()` already does) for every link that goes into an email or `redirectTo`. Keep Supabase's redirect allow-list exact, with no wildcards. (`src/lib/auth/*` was left alone under the brief's rule.)

### L-2: Owners add accounts by id
The `org_members` insert policy lets an Owner add any existing user id as Member or Owner without an invitation. The added person only gains access, so the attacker gets nothing, but it is unexpected. **Recommend:** move all adds to invitations and drop direct INSERT for `authenticated`. This needs `tests/db/permission-core.test.ts` updated.

### L-3: server-side input checks can be bypassed
`referrer_tax_form_save` and `vault_save` can be called straight from a browser with the person's own token. The caller then picks `p_tin_last4` and the sealed blob freely, which skips the server's TIN format check. It only affects the caller's own records, but the "last 4" shown on a W-9 could disagree with the sealed TIN. **Recommend:** check the `tin_last4` and form fields in SQL as well, or make the function server-only and call it from the action with the secret key after the user check.

### L-4: help API without a rate limit
`/api/help` and `/api/help/[slug]` are public GETs that run full-text search, with no rate limit. The build spec says "Rate limits cover every public route". **Recommend:** add a `help` bucket to `src/lib/capture/rate-limit.ts`, or rely on a Vercel firewall rule.

### L-5: proxy skipped for paths ending in an image extension
The proxy matcher in `src/proxy.ts` skips any path ending in `.png`, `.svg` and so on. A page such as `/help/anything.png` is served without the CSP header. `guardPage` still checks sign-in. **Recommend:** limit the exclusion to `/_next/` and the files in `public/`.

### L-6: GET with a side effect
`/partner/bank` creates a Stripe recipient on GET, so another site can trigger it for a signed-in victim (SameSite=Lax cookies). It only creates the victim's own recipient, which is harmless. **Recommend:** make it a POST form.

### L-7: run ingest uses a bearer token
`/api/runs` checks a per-automation secret (hashed, constant-time). The API table in the spec says "signed requests". A leaked token lets someone post fake run counts until the key is retired. **Recommend:** add an HMAC of timestamp plus body, as the Resend check does, when the automations are built.

### L-8: staff and client roles on one account
H-1 blocks a team member from joining a client. The reverse is not blocked: a client user who accepts a team invitation keeps their client membership. **Recommend:** have `accept_invitation` refuse a team invitation, or end the membership, for an address that is an active client member. Also decide whether a deactivated staff account may hold client memberships, because the H-1 trigger checks active staff only.

### I-1: where the vault private key lives
The spec says the private key is readable "only by the reveal function". In this build the same Next.js server also uses it to open AI provider keys (`src/lib/ai`) and W-9 TINs for the tax export. That matches the current design, but a server-side code bug anywhere in the app could reach it. **Recommend:** when moving to production, put the unsealing in a separate function (or a KMS) with its own environment.

## Checked and found sound

- **RLS:** on for every public table. Each table has the two-factor and view-as restrictive policies (tests enforce this). The one view (`referral_program_report`) uses `security_invoker`.
- **Grants:** table and column grants are explicit. Money, audit and signature tables are read-only for users. Never-edited tables have triggers.
- **SECURITY DEFINER functions:** all 140+ set `search_path = ''`. Server-only functions are revoked from `anon` and `authenticated` (checked against the default PUBLIC execute). Every user-callable function checks permission itself, and the writers refuse while viewing as a client. The `private` schema is not exposed.
- **Composite foreign keys:** `(id, org_id)` keys stop child rows from pointing at another company's parent.
- **Storage:** buckets are private. The first folder must equal `org_id` (checked in a constraint and in the policy). Downloads go through audited functions and 60-second links.
- **Server actions:** none trust an org id from the form without a database check. Those that use the secret key check the person, permission and view-as first (billing, payouts, new work, retention, AI, newsletter, push).
- **Webhooks:** each verifies its signature over the raw body. Stripe and Stripe payouts use the SDK, Cal.com uses HMAC and Resend uses Svix with a timestamp window, all compared in constant time. Each event is processed once through `stripe_events` or bookings uniqueness.
- **Cron:** every `/api/jobs/*` route checks `CRON_SECRET` in constant time and refuses when it is unset.
- **Public routes:** origin allow-list, JSON-only, size caps, database-backed rate limits, Turnstile (fails closed in production) and generic answers.
- **Redirects:** `next=` is limited to `/team/...` paths, the auth callback accepts only a fixed `next` value, and the toolkit redirects only to http(s) links set by the team.
- **XSS:** help Markdown is turned into React elements and links are filtered. Newsletter and email HTML is escaped before markup is added. The only `dangerouslySetInnerHTML` uses are the theme script (with nonce) and the escaped newsletter preview.
- **SSRF:** the only fetch to a user-supplied URL is web push. It is limited to known push-service hosts, https, with no redirects.
- **AI:** no tools, so the AI cannot change data. Context comes from the thread's own company, read on the server, and only for sections the writer may see. Internal notes are never included.
- **Headers:** a nonce-based strict CSP with `frame-ancestors 'none'`, HSTS, `nosniff` and a Referrer-Policy. Cookies use SameSite=Lax and Secure in production, and the view-as cookie is httpOnly.
