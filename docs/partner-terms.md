# The referral programs' terms

Two programs, two sets of terms, both supplied on January 2, 2027 and used word for word:

| Program | Terms | Version | Text |
| --- | --- | --- | --- |
| Partners (`/partner`) | MioDio Partner Program Terms | `2027-01-partner` | `src/lib/referrals/terms/partner.ts` |
| Customers (`/refer`) | MioDio Customer Referral Terms | `2027-01-referral` | `src/lib/referrals/terms/customer.ts` |

The author of the texts is not a licensed attorney. Never describe them as attorney-approved.

**Publishing.** Set `PROGRAM_TERMS_EFFECTIVE` in `src/lib/referrals/terms/versions.ts` to the day of publishing. A test fails on GitHub until it is set.

**New wording is a new version.** Change the text, the version in `versions.ts`, and `private.program_terms_version` and `private.program_checkbox_text` in a new database migration, together. Everyone must then accept again before new referrals earn anything. Each acceptance is kept in `private.program_acceptances` with the version, the checkbox words, the time, the IP address and the browser.
