# Toolkit, newsletter and exit offer API (for the website team)

The marketing site (miodiollc.com) shows the free toolkit, a newsletter signup box, and an exit-intent offer that promotes the toolkit. All three talk to the portal through two small public routes. The site holds no secrets.

Base address: `https://app.miodiollc.com`. Only pages on `https://miodiollc.com` and `https://www.miodiollc.com` may call these routes from a browser (plus `http://localhost:3000` and `:3001` outside production). A browser on any other site gets `403 forbidden_origin`.

## 1. List the public toolkit

```
GET /api/toolkit/items
```

No token and no body. Answer:

```json
{
  "ok": true,
  "items": [
    {
      "id": "6f1c…",
      "slug": "lead-reply-templates",
      "title": "Lead reply templates",
      "summary": "Ten replies for new website leads.",
      "kind": "template",
      "category": "Sales",
      "link": "https://app.miodiollc.com/api/toolkit/open/6f1c…?from=site"
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `kind` | `template`, `automation` or `tool_link`. |
| `category` | A label the team chose, or `null`. Group by it if you like. |
| `link` | **Always use this link** for the button. It counts the click (that is how affiliate income is tracked), then sends the visitor to the tool. Open it in a new tab with `rel="noopener"`. The real affiliate address is never sent to the site. |

Only items the team marked "Everyone" and "Show it now" appear. Items for leads and clients appear only inside the portal. The answer is cached for 5 minutes, so a change in the portal can take that long to show.

Errors: `403 forbidden_origin`, `500 server_error` (`{ "ok": false, "error": "…" }`). On an error, hide the toolkit block rather than showing a broken one.

## 2. Subscribe to the newsletter

```
POST /api/capture/subscribe
Content-Type: application/json
```

```json
{
  "email": "ana@example.com",
  "consent": true,
  "consentVersion": "2027-01-v1",
  "consentPrechecked": false,
  "country": "US",
  "source": "exit_offer",
  "turnstileToken": "<from the widget>"
}
```

| Field | Required | Rules |
| --- | --- | --- |
| `email` | Yes | A normal email address, at most 254 characters. |
| `consent` | Yes | Must be `true`: the box is ticked when the visitor presses the button. Anything else is refused. |
| `consentVersion` | Yes | Which wording of the consent box was on screen. Only versions the portal knows are accepted (an unknown one gets `500`). Today that is `2027-01-v1`: "Send me MioDio's newsletter and marketing emails. I can unsubscribe at any time." New wording needs a new version, added to `private.newsletter_wordings` in a portal migration first. |
| `consentPrechecked` | No, but please send it | Always `false`: the box starts unticked and the visitor ticks it themselves. |
| `country` | No, but please send it | The visitor's two-letter country code (for example from Cloudflare's `CF-IPCountry`). |
| `source` | No | Where the form was: `site_footer` (default), `exit_offer`, `toolkit`, `site_chat`, `live_plan`, `calculator`. |
| `turnstileToken` | Yes | A fresh Cloudflare Turnstile token (they work once and last 5 minutes). |

No other fields are accepted (an unknown field gets `400`).

**The consent box.** It starts unticked for everyone, in every country, and shows the exact wording of the version you send. The portal keeps the proof: the exact wording, the form, the time, the visitor's IP address (taken by the portal itself), whether the box started ticked, and the country. The proof is kept for 5 years after the person unsubscribes (`public.subscriber_consents`). If the visitor unticks the box, do not call this route.

Answer: `200 { "ok": true }`, also when the address was already on the list (the form must never reveal who is subscribed). Say something like "You're on the list."

Errors (`{ "ok": false, "error": "…" }`):

| Status | Error | What to do |
| --- | --- | --- |
| 400 | `invalid_request` | A field is missing or malformed. Check the form. |
| 403 | `forbidden_origin` | Called from a page that is not the site. |
| 403 | `verification_failed` | Turnstile said no. Get a fresh token and try once more. |
| 413 | `payload_too_large` | Body over 4 KB. |
| 415 | `unsupported_media_type` | Send `Content-Type: application/json`. |
| 429 | `rate_limited` | More than 5 signups in 10 minutes from one IP. Ask the visitor to try later. |
| 500 | `server_error` | Try again later. |

Signups are single opt-in: no confirmation email is sent. Someone who unsubscribed and signs up again is put back on the list with a new consent record. An address that bounced or complained stays off the list.

The "email me my plan" and calculator forms take the same two optional fields (`consentPrechecked`, `country`) next to `newsletter: true` and `consentVersion`.

## 3. The exit offer

When a visitor is about to leave (the mouse heads for the top of the window on a computer, or a quick scroll up or back on a phone), show one small offer that promotes the free toolkit:

1. Show it **once per visitor** (remember it in `localStorage` for 30 days), never on the checkout or chat pages, and never while the chat is open.
2. Show a few toolkit items from `GET /api/toolkit/items` (their `link` buttons work without an email).
3. Offer the newsletter with the same consent box rules as above, and call `POST /api/capture/subscribe` with `"source": "exit_offer"`.
4. A clear close button; Escape closes it too.

The team sees exit-offer signups in Team > Content > Newsletter, with their source.

## Unsubscribing (for reference)

Every newsletter carries its own signed unsubscribe link (`https://app.miodiollc.com/unsubscribe/<token>`) and the one-click headers mail apps use. Nobody needs to sign in. The site does not need its own unsubscribe page.
