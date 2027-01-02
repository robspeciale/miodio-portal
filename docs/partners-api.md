# Partners API (for the website team)

The marketing site's "Become a partner" form sends applications to the portal. People who already have a portal account can also apply on the portal's **Partner program** page (`/partner`). Either way the MioDio team reviews each application; an approved partner gets an email with their code and signs in with the same address.

## Send an application

```
POST https://app.miodiollc.com/api/partners/apply
Content-Type: application/json
```

```json
{
  "email": "alex@example.com",
  "name": "Alex Rivera",
  "brand": "Alex Reviews",
  "website": "https://alexreviews.example",
  "promotion": "My newsletter for small agencies (4,000 readers)",
  "termsVersion": "2027-01-partner",
  "turnstileToken": "<from the widget>"
}
```

| Field | Required | Rule |
| --- | --- | --- |
| `email` | Yes | The applicant's email. They sign in to the portal with it later. |
| `name` | Yes | 1 to 120 characters. |
| `brand` | No | Brand or business name, at most 100 characters. Their referral code is made from it. |
| `website` | No | A full `http://` or `https://` address, at most 300 characters. |
| `promotion` | No | How they will talk about MioDio, at most 1,000 characters. |
| `termsVersion` | Yes | The version of the partner terms the form showed, today `2027-01-partner` (`docs/partner-terms.md`; the full text is in `src/lib/referrals/terms/partner.ts`, the checkbox wording in `versions.ts` next to it). The form must show the terms and that checkbox, unticked; send the application only when it is ticked. An older version gets `400`. |
| `turnstileToken` | Yes | A fresh Cloudflare Turnstile token (same widget as the intake chat). |

Any other field gets `400 invalid_request`. The body may be at most 4 KB. No sign-in is needed.

**Answer:** `200 { "ok": true }`, also when that email already applied or is already a partner (the answer never says who is in the program). Show "Thanks! The MioDio team will review your application."

### Errors

All errors are `{ "ok": false, "error": "<code>" }`, with no details.

| Status | `error` | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | The body is not valid JSON or breaks a rule above. |
| 403 | `forbidden_origin` | The call came from a site that is not allowed. |
| 403 | `verification_failed` | Turnstile said no. |
| 413 | `payload_too_large` | The body is over 4 KB. |
| 415 | `unsupported_media_type` | Not `application/json`. |
| 429 | `rate_limited` | More than 3 applications in an hour from this IP address. |
| 500 | `server_error` | Something broke on the portal. |

## Partner links

A partner's links work exactly like a client's (`docs/referrals-api.md`): `https://miodiollc.com/?ref=<code>` on the site and `https://app.miodiollc.com/r/<code>` into the portal. Nothing changes on the site for partners.
