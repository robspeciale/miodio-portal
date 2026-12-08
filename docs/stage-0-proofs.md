# Stage 0 proofs

Four technical points from the plan, each proved with working code before the
build depends on it. Run date: December 8, 2026, against a local Supabase stack
(`npx supabase start`) with real Supabase Auth.

## 1. Shared sign-in cookie: PASSED

`proofs/shared-cookie.mjs` signs in on a stand-in portal (`app.miodio.test`) in a
real browser, then visits a stand-in site (`www.miodio.test`).

| Cookie domain | Portal sign-in | Site recognizes the visitor |
|---|---|---|
| `.miodio.test` (parent domain) | yes | yes |
| portal host only | yes | no |

Decision: production sets `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN=.miodiollc.com`
(see `src/lib/supabase/cookie-options.ts`). The marketing site must use the same
setting when it starts creating lead accounts. The one-time handoff link
fallback is not needed.

## 2. Post-quantum library: PASSED, using @noble/post-quantum

`src/lib/crypto/seal.ts`, tested by `tests/seal.test.ts` (6 tests): each secret is
encrypted with AES-256-GCM under its own key, and that key is wrapped with the
hybrid ML-KEM-768 + X25519 key exchange. Opening fails with the wrong master key,
on another client's record, or after any change to the stored data.

Decision: use `@noble/post-quantum` 0.7.1 (with `@noble/curves`, independently
audited). Node's own ML-KEM only exists from Node 26.10 and is marked "active
development"; this sandbox and Vercel's current runtimes do not have it.
Risk to note: noble-post-quantum is self-audited, not yet independently audited.
Every sealed value carries a format version, so we can move to Node's built-in
version later by re-sealing, without a schema change.

## 3. View as client: PASSED

`supabase/migrations/20261208000200_view_as_client.sql`, tested by 6 database tests.
A superadmin starts a session with a reason (at least 10 characters); the portal
sends its id in an `x-view-as` header. The database then shows only that client,
as its Owner sees it, refuses every insert, update and delete on every table,
and ignores the header if the session is someone else's, made up, ended, older
than 30 minutes, or the user has not passed two-factor. Each start and end is in
the audit log, and the client's Owner can read the session record.
A CI check fails if any new table is missing the read-only lock.

## 4. Passkeys: WORK; ship ON as a sign-in method, NOT as two-factor

`proofs/passkeys.mjs` used a virtual security key in Chromium: password sign-in,
register a passkey, sign out, sign back in with only the passkey. All steps
succeeded with supabase-js 2.120 and Supabase Auth v2.199.

Finding: a passkey sign-in is assurance level `aal1` (amr `passkey`), so it does
not count as two-factor.

Decision:
- Clients: passkeys switched on as a sign-in choice next to Google, email link and password.
- Team: still must set up an authenticator app at first sign-in (Rob's rule,
  December 7, 2026). A passkey can replace typing the password, never the code.
- Later option: Supabase's WebAuthn MFA factor would let a security key serve
  as the second factor. Not switched on yet.
