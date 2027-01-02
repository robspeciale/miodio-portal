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
  "consent": "2027-01-02-en",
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
| `consent` | Send it always | The version of the AI notice the visitor agreed to with "Start chat": its date and language, like `2027-01-02-en` or `2027-01-02-es`. Send **nothing** to the portal before they agree. The portal saves it on the chat with the time, once, and deletes it with the chat. |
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
  "plan": {
    "items": [
      { "offer": "ai_fibers", "name": "AI Fibers", "does": ["Answers calls you miss on a job", "Books the visit on your calendar"] }
    ],
    "verify": ["Which calendar you use"]
  },
  "offerBooking": true,
  "bookingTimes": ["2027-01-05T15:00:00.000Z", "2027-01-05T19:00:00.000Z"]
}
```

- `reply`: always present. Show it as plain text, not HTML.
- `recommendations` and `alternatives`: only when this reply recommends. Each time they are the full current list, so replace the cards you show. An **empty** `recommendations` list means the visitor turned the last one down: take the cards away. `listedPriceCents` appears **only** on offers with a listed price. AI Fibers and Custom Software never have a price. Show "Quoted by the team" for them.
- `askBudget`: present (always `true`) when this reply asks for the budget comfort range. Show the budget buttons, and send the visitor's pick as `budget` with their next message. It is never sent once a budget is saved.
- `plan`: present when the visitor liked the recommendation. Show it under the reply as a card called **Your plan** (never "proposal" or "quote"): each service with its `does` lines, its price only when `listedPriceCents` is there, then a note that someone on the team verifies everything before anything gets set up, with the `verify` lines (may be empty). A later `plan` replaces it.
- `soFar`: present when this reply changed the live card beside the chat: `{ "business": "Plumbing company, 6 people", "leak": "Missed calls while on a job", "fibers": [{ "name": "…", "why": "…" }] }`. It is always the whole card, so replace the old one. `business` and `leak` are `null` until known, and `fibers` may be empty. It never holds a price. Take the card away once there is a recommendation.
- `offerBooking` and `bookingTimes`: present when this reply offers the **free 30-minute Clarity Call**. `bookingTimes` are the team's real open times (ISO, UTC, soonest first, at most 18). Show them in the visitor's own time zone with a name and an email field, and keep them on screen until one is booked (see "Booking the Clarity Call"). An **empty** list means the calendar is full or can't be reached: show the name and email form instead (see "Leaving a name and email"). The AI is told which of the two is on screen, so its words match.
- `checkout`: comes with `offerBooking` when the visitor can pay online (Stripe is set up). The free Clarity Call (`bookingTimes`) is always the main button. Under it, show a small "Skip the call and buy now" link that opens `order` (see "Ordering"). Without `checkout`, show only the free Clarity Call.

  ```json
  "checkout": {
    "buy": [
      { "offer": "mcc_starter", "name": "MioDio Command Center Starter", "listedPriceCents": 250000, "depositCents": 125000, "recommended": true },
      { "offer": "mcc_full", "name": "MioDio Command Center Full", "listedPriceCents": 500000, "depositCents": 250000, "recommended": false }
    ],
    "session": {
      "remoteCents": 150000, "onsiteCents": 250000, "remoteMinutes": 90, "onsiteMinutes": 180,
      "times": { "remote": ["2027-01-05T15:00:00.000Z"], "onsite": ["2027-01-11T14:00:00.000Z"] }
    }
  }
  ```

  `checkout.order` is the order the AI put together, added up by the portal from the price list (`null`: nothing to order yet). Amounts are in cents:

  ```json
  "order": {
    "lines": [{ "offer": "fiber_standard", "name": "AI Fiber, Standard", "quantity": 1, "unitCents": 200000, "totalCents": 200000 }],
    "totalCents": 200000, "depositCents": 100000, "unlisted": [], "needsPrice": [],
    "delivery": ["Your order: building takes time, so …"], "steps": ["Planning: …", "Building", "Testing", "Walkthrough: …"],
    "bankNote": "Bank payments take …",
    "bots": null
  }
  ```

  A later `order` replaces it. When `needsPrice` holds lines, the customer can't pay yet: show why, and a button that sends the order to the team.

  `bots` is set only when a Command Center is ordered: `{ "max": 5, "options": [{ "name": "Lead Responder", "description": "…" }], "chosen": [{ "name": "Lead Responder", "description": "…" }] }`. Let the customer tick at most `max` of the options, and at least one: the agreement lists the bots by name.

  `buy` is empty when nothing on the plan has a listed price (AI Fibers, Custom Software): the Strategy Session is then the only paid way. An empty list in `times` means there are no open times. See "Booking a Strategy Session" and "Buying a service".
- Long chats: after 25 visitor messages the portal stops asking the AI and answers every message with one fixed closing line, with `offerBooking: true` unless a review is already booked. It is still `mode: "ai"`, so nothing special is needed.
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

## Leaving a name and email

When `offerBooking` comes with no `bookingTimes`, and whenever the AI is paused, show a short form: name, email and an optional phone number.

```
POST https://app.miodiollc.com/api/intake/contact
```

```json
{ "intakeSessionId": "uuid", "name": "Ana Diaz", "email": "ana@example.com", "phone": "555 010 2030", "turnstileToken": "<from the widget>" }
```

Leave `phone` out when it is empty. The answer is `{ "ok": true, "reply": "Thanks, Ana! …" }`: show `reply` and take the form away. The portal saves the details on the chat, alerts the team's admins (Team > Leads > Website chats) and emails a new visitor their "set up your account" link. Sending it again corrects the details. The errors are the same as below, except that the body may be at most 4 KB and the limit is 10 an hour from one IP address.

## All open times

`bookingTimes` and `checkout.session.times` carry only a few times. The website's booking calendar shows every one, so it asks for them when it opens:

```
GET https://app.miodiollc.com/api/intake/times
```

```json
{
  "ok": true,
  "times": { "review": ["2027-01-05T15:00:00.000Z"], "remote": ["2027-01-05T15:00:00.000Z"], "onsite": ["2027-01-11T14:00:00.000Z"] },
  "minutes": { "review": 30, "remote": 90, "onsite": 180 },
  "session": { "remoteCents": 150000, "onsiteCents": 250000 }
}
```

`session` holds the prices of a Strategy Session, or `null` while it can't be paid for online (Stripe is not set up): then offer only the free call. `review` is for the free call, the other two are for a Strategy Session. An empty list means no open times. No token, no sign-in and no Turnstile: it only reads open times, like the public booking page (`/book`). The limit is 60 looks per 10 minutes from one IP address. A `500` means the calendar can't be read right now: fall back to the times from the chat. Booking always checks the calendar again.

## Booking the Clarity Call

When the visitor taps a time, send it with their name and email. The portal checks the calendar again, books it, and answers with the line to show in the chat. **Only say "booked" when `status` is `booked`.**

```
POST https://app.miodiollc.com/api/intake/book
Content-Type: application/json
Authorization: Bearer <the visitor's Supabase access token>
```

```json
{
  "intakeSessionId": "uuid",
  "start": "2027-01-05T15:00:00.000Z",
  "name": "Ana Diaz",
  "email": "ana@example.com",
  "timeZone": "America/Chicago",
  "turnstileToken": "<from the widget>"
}
```

Every field is required, except `intakeSessionId`: leave it out when the visitor has no chat (the "Book a call" button). A chat is then started for them, and may be given `referralCode` and `trafficSource` like a first message. Every answer below carries `intakeSessionId`: send it with the next try. `start` is one of the `bookingTimes`, unchanged. `timeZone` is `Intl.DateTimeFormat().resolvedOptions().timeZone`.

```json
{ "ok": true, "status": "booked", "startsAt": "2027-01-05T15:00:00.000Z", "reply": "You're all set, Ana! …" }
{ "ok": true, "status": "taken", "reply": "That time was just taken, sorry! …", "bookingTimes": ["…"] }
```

| `status` | Meaning |
| --- | --- |
| `booked` | It is on the calendar and the invitation email is on its way. Take the times away. A second booking in the same chat answers `booked` with the first time. |
| `taken` | Someone else just took that time. Nothing is booked. Show the new `bookingTimes`. |
| `unsure` | The calendar did not give a clear yes. Show `reply`, which says what to do, and the new `bookingTimes`. |
| `unavailable` | The calendar can't be reached. Nothing is booked. |
| `already` | Only without a chat: this email address already has a free call coming up. Nothing new is booked, and there is no `intakeSessionId`. |

Always show `reply`. The errors are the same as below, except that the body may be at most 8 KB and the limit is 10 tries an hour from one IP address.

## Booking a Strategy Session

```
POST https://app.miodiollc.com/api/intake/session
```

```json
{ "intakeSessionId": "uuid", "turnstileToken": "<from the widget>" }
```

Starts the purchase and answers with its page on the portal, `payUrl`: `{ "ok": true, "status": "pay", "intakeSessionId": "uuid", "reply": "…", "payUrl": "https://app.miodiollc.com/strategy-session/…" }`. Send the visitor there. Nothing is held or charged yet. On that page they can book a free Clarity Call instead, or go on: remote or onsite, bank or card, a short preparation page, and the time. By card they pick the time and pay right away. By bank they pay first, and get a link by email to pick a time once the payment clears. Asking again from the same chat gives the same page.

`intakeSessionId` may be left out, exactly as for the Clarity Call (then `referralCode` and `trafficSource` may be sent). `place` (`remote` or `onsite`) is optional, and so is everything an older copy of the site sends: `start`, `address` (only with `onsite`), `name`, `email`, `timeZone`, `agreed`. The page then starts filled in.

`"status": "unavailable"`: it can't be bought online now. Show `reply`.

## Ordering

```
POST https://app.miodiollc.com/api/intake/order
```

```json
{
  "intakeSessionId": "uuid", "totalCents": 200000,
  "name": "Ana Diaz", "email": "ana@example.com", "title": "Owner", "company": "Diaz Plumbing LLC", "entity": "Florida LLC",
  "address": "1 Main St, Tampa, FL 33601", "bots": ["Lead Responder"], "turnstileToken": "<from the widget>"
}
```

`bots` holds the names they ticked. Leave it out when the order has no `bots`.

The items are never sent: the portal reads the newest order from the chat it saved. `totalCents` says what the visitor saw. When `needsPrice` holds lines, leave out `title`, `company`, `entity` and `address`. Always show `reply`.

| `status` | Meaning |
| --- | --- |
| `sign` | Send the visitor to `url`, where they get a code by email, read what is and isn't included, tick every box, sign, and choose 50% or 100%, by bank or card. MioDio signs once the payment clears, and then both sides get the signed copy. The words next to each box and the times are saved with the signature. |
| `needs_price` | The team has the order and will email a price. |
| `changed` | The price changed. Nothing was ordered: show the new `order`. |
| `details` | A field is missing, or no bots are picked. |
| `unavailable` | Nothing was ordered or charged. |

The errors are the same as for the chat, except that the body may be at most 8 KB and the limit is 20 tries an hour from one IP address.

## Buying a service

The older way to buy one Command Center. The website stops using it once it shows `order`.

```
POST https://app.miodiollc.com/api/intake/buy
```

```json
{
  "intakeSessionId": "uuid", "offer": "mcc_starter", "name": "Ana Diaz", "title": "Owner", "email": "ana@example.com",
  "company": "Diaz Plumbing LLC", "entity": "Florida LLC", "address": "1 Main St, Tampa, FL 33601", "turnstileToken": "<from the widget>"
}
```

`offer` is one of `checkout.buy`. The details go into the agreement, so they are plain text on one line. The answer is `{ "ok": true, "status": "sign", "reply": "…", "url": "https://pay.miodiollc.com/o/…" }`: send the visitor to `url`, where they get a code by email, sign, and pay the deposit or the full price. The link is emailed too. `"status": "unavailable"` means nothing was made or charged: show `reply`.

For both: always show `reply`. The errors are the same as for the chat, except that the body may be at most 8 KB (4 KB for a service) and the limit is 10 tries an hour from one IP address.

Allowed origins: `https://miodiollc.com` and `https://www.miodiollc.com` (plus `http://localhost:3000` and `:3001` outside production). The CORS preflight allows the `Content-Type` and `Authorization` headers.
