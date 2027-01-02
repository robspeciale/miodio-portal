# Review items: partners and cash payouts (stage 3)

Choices made while building the partner program and cash payouts
(migration `supabase/migrations/20261213105000_partners_payouts.sql`, code in
`src/lib/payouts/`, screens `/partner`, `/refer` and
`/team/affiliates/partners`, `/team/affiliates/payouts`). The lead merges
these rows into `docs/professional-review.md`.

**Changed on January 2, 2027** by the supplied program terms (`docs/partner-terms.md`, migrations `20270102160000` and `20270102161000`). Where a row below differs, this list is right:

- Cash or credit is chosen for each reward, by partners only. Customers earn credit only. Credit never turns back into cash.
- Credit needs a company of the partner's own in the portal. Without one, the reward waits; no company is made for them.
- A refund or lost dispute cancels a reward only when it happened during the 30-day hold. Later, a superadmin takes a reward back only for an error, fraud or a breach, with a written reason.
- A partner who left is still paid the cash they earned.
- A W-9 is needed before the bank form and the cash choice, not only before the payout.

| Area | Choice made | Reviewer | Status |
|------|-------------|----------|--------|
| Partner terms | A DRAFT text (`docs/partner-terms.md`, version `2026-12-draft`) is shown on the application; the applicant must tick "I accept" and the version and time are stored. It has not been reviewed. It includes the owner's two rules: disclose the commission whenever sharing, and no ads on the MioDio name (including misspellings and domains). | Attorney | To review |
| Commission disclosure | The terms require a clear "I earn a commission" statement; the partner dashboard repeats the reminder next to the link. The portal cannot check what partners post. | Attorney | To review |
| Who becomes a partner | Anyone with a confirmed email (not the team) can apply, in the portal or on the website; admins and superadmins (`affiliates.manage`) approve or decline with a reason the applicant sees. One open application per email. An approved applicant without an account is linked at their first sign-in with that confirmed email. | Owner | To review |
| Credit vs cash | Partners start on cash, clients on credit; each can switch at any time (for a client company only the Owner, `referrals.payout_choice`). Switching to credit turns payable cash not yet in a payout into credit at once, with the rule's credit bonus. Switching to cash changes only rewards that become payable later. | Owner, accountant | To review |
| Partner credit needs a company | A partner who picks credit gets it in a company they own; if they have none, a lead company named after their brand is made with them as Owner. | Owner | To review |
| Minimum and roll-over | Cash is paid only when the balance is at least $50 (setting `referrals.min_payout_cents`); a smaller balance rolls over to the next month. Nothing expires. | Owner, accountant | To review |
| Approval rules | A payout waits for a superadmin (`payouts.approve`) when it is above $500 (`referrals.approval_cents`; exactly $500 does not wait), when it is the referrer's first payout, or when a referral behind it was ever held by the fraud checks (shared domain). Others go out by themselves on the 1st. A superadmin can also hold a payout with a reason. | Owner | To review |
| Instant transfer fee | Standard bank transfers (ACH) are free to the referrer. Instant transfers (RTP) cost $2.50 (`referrals.instant_fee_cents`), taken off the payout, so the referrer pays it. The fee is shown before they pick it. | Owner, accountant | To review |
| Run day | The daily job builds the month's run on the 1st (UTC; the 2nd and 3rd catch up) and sends approved payouts every day. A payout approved later in the month goes out at once. | Owner | To review |
| US only, no PayPal | Cash goes by Stripe Global Payouts to US bank accounts only (the recipient's country is set to US); there is no PayPal. A partner outside the US takes credit. | Owner, attorney | To review |
| W-9 before cash | No cash payout without a signed W-9 on file (checked in code and again in the database). The portal's W-9 asks for the IRS form's fields (Rev. March 2024) with the certification text and a typed signature; it stores who signed, when, from which IP (signed client address), and the form version. Signing again replaces the old form (kept as "superseded"). It does not collect backup-withholding exemption codes or FATCA codes. | Accountant, attorney | To review |
| Tax ID storage | The full SSN/EIN is sealed with the vault's key (the same post-quantum sealing as saved logins) before it is stored, in a table no API role can read; only its last 4 digits are visible. The audit log never records W-9 details. | Attorney | To review |
| Accountant export | Superadmins (`billing.settings`) can download a CSV per tax year with the cash paid to each referrer, their W-9 details and the FULL tax ID, for the accountant to file 1099-NECs. Each download is written to the audit log. The file must be handled as sensitive after download. | Accountant, attorney | To review |
| 1099 threshold | The 1099 report flags referrers whose cash payouts in a calendar year reach $2,000 for 2026 (the owner's note; $600 for years before 2026). It counts the gross amount of payouts marked paid in that year (before the instant fee), by the date the payout was paid. Credit rewards are not counted. The accountant files the 1099s; the portal does not file anything. | Accountant | To review |
| Instant fee and the 1099 | The 1099 amount is the gross payout (the fee is the referrer's cost, kept from the payout). The report also shows the fees. | Accountant | To review |
| Clawbacks | A cash reward reversed after it was paid out (full refund or lost dispute) is taken off the referrer's next payout. If no later payout comes, the team settles it by hand. A reward reversed before the money left is simply removed from the payout. | Attorney, accountant | To review |
| Failed payouts | A transfer that fails or comes back makes its rewards payable again for the next month; the team is alerted. | Owner | To review |
| Paused partners | A paused or removed partner earns nothing new; their payable cash waits (it is not forfeited). | Owner, attorney | To review |
| Monthly statement | On the 1st every referrer with rewards gets a statement email for the month before: rewards earned, added as credit, paid in cash, on hold, payable cash waiting, this month's payout, and a W-9 reminder when needed. No client names. | Owner | To review |
| Partner privacy | A partner sees each referral's first name, the city of the company's billing address and the names of the services bought; never the company name, contact details, invoices or amounts paid by the client. Clients on /refer still see first name and status only. | Attorney | To review |
| Application data | Applicant name, email, brand, website and promotion text are kept with the application and kept out of the audit log. Declined applications are kept; there is no deletion job yet. | Attorney | To review |
| Retention | Payouts are never deleted (database guard), only by the retention job when it exists (7-year money records). W-9 forms are kept while the referrer exists; how long after the last payout is not decided. | Attorney, accountant | To review |
| Payouts not switched on | Until Stripe switches on MioDio's financial account and the three environment variables are set, no bank account can be added and nothing is sent; runs are still built so approvals can be reviewed, and cash stays payable. Screens say "Cash payouts are not switched on yet". | Owner | To review |
