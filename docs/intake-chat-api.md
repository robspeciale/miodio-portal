# Intake Chat API (for the website team)

The site's chat sends every visitor message to the portal. The portal asks the AI, saves the answer, and replies. When the AI is paused, the portal says so and the site runs its scripted chat instead.

## Before the first message

1. Show the Cloudflare Turnstile widget. **Every request needs a fresh token** (tokens work once and last 5 minutes). Use the widget's `execute`/`reset` to get a new one per message.
2. Sign the visitor in anonymously with the **portal's** Supabase project: `supabase.auth.signInAnonymously()` with the portal's URL and publishable key. Keep the session in the browser. Send its access token on every request. Supabase refreshes it for you.

## Request

```
POST https://app.miodiollc.com/api/intake/chat
Content-Type: application/json
Authorization: Bearer <the visitor's Supabase access token>
```

```json
{
  "intakeSessionId": "uuid",
  "message": "We spend hours on invoices every week",
  "answers": { "buildOrRun": "built" },
  "budget": { "lowCents": 300000, "highCents": 600000 },
  "recommendations": [{ "offer": "ai_fibers", "reason": "You want it built for you" }],
  "referralCode": "ana-7",
  "trafficSource": { "utm_source": "google", "referrer": "/pricing" },
  "turnstileToken": "<from the widget>"
}
```

| Field | Required | Rules |
| --- | --- | --- |
| `intakeSessionId` | No | Leave it out on the first message to start a chat. Send the id you got back on every later message. |
| `message` | Yes | What the visitor typed, 1 to 2,000 characters. |
| `answers` | No | Saved answers from buttons or the script. A flat object of at most 30 entries. Keys: letters, digits and `_`, starting with a letter, at most 40 characters. Values: text (at most 500 characters), number or true/false. |
| `budget` | No | The budget comfort range from buttons, in whole cents. `highCents` is `null` for "over this amount", and must be above `lowCents`. |
| `recommendations` | No | The scripted chat's own cards: at most 6, each `{offer, reason?}`. Only used in scripted mode. Unknown offer keys are dropped. Never send a price. |
| `referralCode` | No | `?ref=` from the link: letters, digits, `-` and `_`, at most 64. **First message only.** |
| `trafficSource` | No | UTM values and the referring page: a flat object of at most 10 text values (at most 200 characters each). **First message only.** |
| `turnstileToken` | Yes | A fresh Turnstile token. |

Any other field, or a field in the wrong shape, gets `400 invalid_request`. The body may be at most 16 KB.

Offer keys: `mcc_starter`, `mcc_full` (MioDio Command Center), `ai_fibers`, `custom_software`. The portal accepts only offers active in its catalog.

## Responses

### AI mode

```json
{
  "ok": true,
  "mode": "ai",
  "intakeSessionId": "uuid",
  "livePlanId": "uuid or null",
  "reply": "Text to show the visitor",
  "recommendations": [
    { "offer": "ai_fibers", "name": "AI Fibers", "reason": "You want it built for you" },
    { "offer": "mcc_starter", "name": "MioDio Command Center Starter", "reason": "…", "listedPriceCents": 250000 }
  ],
  "alternatives": [{ "offer": "custom_software", "name": "Custom Software", "reason": "…" }],
  "askBudget": true,
  "offerBooking": true
}
```

- `reply`: always present. Show it as plain text, not HTML.
- `recommendations` and `alternatives`: only when this reply recommends. Each time they are the full current list, so replace the cards you show. An **empty** `recommendations` list means the visitor turned the last one down: take the cards away. `listedPriceCents` appears **only** on offers with a listed price. AI Fibers and Custom Software never have a price. Show "Quoted after your Strategy Session" for them.
- `askBudget`: present (always `true`) when this reply asks for the budget comfort range. Show the budget buttons, and send the visitor's pick as `budget` with their next message. It is never sent once a budget is saved.
- `offerBooking`: present (always `true`) when this reply offers a Strategy Session. Show the times (Cal.com, as today).
- Long chats: after 25 visitor messages the portal stops asking the AI and answers every message with one fixed closing line and `offerBooking: true`. It is still `mode: "ai"`, so nothing special is needed.
- `livePlanId`: the Live plan once there are recommendations, else `null`. Use it (or `intakeSessionId`) with `POST /api/capture/plan` for "Email me my plan".

### Scripted mode (fallback signal)

```json
{ "ok": true, "mode": "scripted", "intakeSessionId": "uuid", "livePlanId": "uuid or null" }
```

The AI is paused (monthly spending cap, the per-chat limit of $2, or the AI is unavailable). **This is not an error.** Switch to the scripted chat for the rest of this conversation. Keep posting each visitor answer to this same route, with the script's `answers`, `budget` and `recommendations`. The portal saves them, and from then on always answers `scripted` for this chat. Your team's session host still gets a brief, filled from a template.

### Errors

All errors are `{ "ok": false, "error": "<code>" }`, with no details.

| Status | `error` | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | The body is not valid JSON or breaks a rule above. |
| 401 | `unauthorized` | The `Authorization` token is missing, expired or not genuine. Refresh the Supabase session and retry. |
| 403 | `forbidden_origin` | The call came from a site that is not allowed. |
| 403 | `verification_failed` | Turnstile said no. Get a fresh token and retry once. |
| 404 | `not_found` | No such chat, or the chat belongs to another visitor. Start a new chat (leave out `intakeSessionId`). |
| 413 | `payload_too_large` | The body is over 16 KB. |
| 415 | `unsupported_media_type` | Not `application/json`. |
| 429 | `rate_limited` | More than 40 messages in 10 minutes from this IP address. Wait and retry. |
| 500 | `server_error` | Something broke on the portal. Fall back to the scripted chat. |

Allowed origins: `https://miodiollc.com` and `https://www.miodiollc.com` (plus `http://localhost:3000` and `:3001` outside production). The CORS preflight allows the `Content-Type` and `Authorization` headers.
