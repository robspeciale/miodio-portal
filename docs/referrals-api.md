# Referrals API (for the website team)

Clients share a link like `https://miodiollc.com/?ref=pat-7`. The **site** remembers the code and hands it to the portal. The portal decides who gets the credit and pays the reward. Three small jobs for the site:

1. Record the visit (`POST /api/referrals/click`).
2. Keep the code in a cookie for **90 days**. A newer link wins over an older one.
3. Pass the code on: in the intake chat, and in links into the portal.

## 1. Record the visit

When a page loads with `?ref=<code>`, send one request:

```
POST https://app.miodiollc.com/api/referrals/click
Content-Type: application/json
```

```json
{
  "code": "pat-7",
  "page": "/pricing",
  "turnstileToken": "<from the widget>"
}
```

| Field | Required | Rule |
| --- | --- | --- |
| `code` | Yes | The `?ref=` value: 3 to 32 letters, digits, `-` and `_`. Case does not matter. |
| `page` | No | The landing page **path only** (no host, no query string), at most 300 characters. Anything else is dropped. |
| `turnstileToken` | Yes | A fresh Cloudflare Turnstile token (same widget as the intake chat). |

Any other field gets `400 invalid_request`. The body may be at most 2 KB. No sign-in is needed.

**Answer:** always `200 { "ok": true }`, whether or not the code exists. The answer never says which codes are real, so do not use it to check a code.

### Errors

All errors are `{ "ok": false, "error": "<code>" }`, with no details. Recording a visit is never worth bothering the visitor: on any error, keep the cookie and move on.

| Status | `error` | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | The body is not valid JSON or breaks a rule above. |
| 403 | `forbidden_origin` | The call came from a site that is not allowed. |
| 403 | `verification_failed` | Turnstile said no. |
| 413 | `payload_too_large` | The body is over 2 KB. |
| 415 | `unsupported_media_type` | Not `application/json`. |
| 429 | `rate_limited` | More than 20 visits in 10 minutes from this IP address. |
| 500 | `server_error` | Something broke on the portal. |

## 2. Keep the cookie (shared with the portal)

- Name `miodio_refs`, domain `.miodiollc.com`, path `/`, `SameSite=Lax`, `Secure`, for **90 days**. The portal reads and writes the same cookie (`src/lib/referrals/links.ts`; the site's copy is `lib/referral-cookie.ts`).
- Value: `code.time.kind`, newest first, joined by `~`, at most ten. `time` is seconds since 1970 in base 36. `kind` is `l` for a link and `t` for a code the visitor typed.
- Keep the older codes: the last link wins, but when the newest code is not valid the newest earlier valid one does.

## 3. Pass the code on

**Intake chat.** Send the code as `referralCode` on the **first** message of a chat (see `docs/intake-chat-api.md`). If the visitor typed a code into a form or the chat, send that one instead of the cookie: a typed code beats a link.

**Links into the portal.** When a visitor with the cookie clicks "Sign up", "Client portal" or similar, send them through:

```
https://app.miodiollc.com/r/<code>
```

The portal records the visit, keeps its own 90-day cookie on its domain, and forwards them to sign-up. Without a code, link to the portal as usual.

## What the portal does with it (for reference)

- Only a **new** company earns a reward for the referrer. A company already talking to MioDio (an account, a chat, or a booked session with the same email) cannot be claimed.
- One referrer per client. When a client registered a lead by name first, that reservation (90 days) wins over a link.
- Referring yourself earns nothing. A referred company with the same email domain as the referrer (not Gmail and the like) is held for the team to check.
- Codes are case-insensitive. A referrer can choose their own code, at most 3 times in 30 days, after accepting a notice (the accepted words are saved). A dropped code keeps working for them until someone else takes it. That is possible only 90 days after they drop it or leave the program, and only once the team releases it on Affiliates > Program (codes that look like a person's or business's name start blocked); until then others see "Already taken". The old owner can ask that nobody else ever gets the code, only because it is their name, business name, nickname or social media name, or their brand, product or trademark; the team approves or denies. A new code that looks like someone's name or a well-known brand does not work until the team approves it. The team can change or remove any code at any time, and then it stops working in old links too. From then on new referrals made with that code count for the new owner; earlier ones do not move. Names such as "miodio", "admin" and "support", and rude words, are refused.
