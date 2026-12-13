# Data retention: choices for professional review

Every legal, privacy or accounting choice made while building scheduled data
deletion, its warnings and the company export (stage 3). The lead merges these
rows into `docs/professional-review.md`. Code: migration
`supabase/migrations/20261213104000_data_retention.sql`, `src/lib/retention/*`,
the screen `/team/data-retention` and the export panel on `/files`.

| Area | Choice made | Reviewer | Status |
| --- | --- | --- | --- |
| Records period | Agreements, signatures, quotes, invoices, payments, credits, care plans and referral rewards are kept 2,557 days (7 years) after the day the client's work ended, then deleted with the company row. A lead's paid Clarity Session counts from the session's date. | Accountant | To review |
| Audit trail period | Audit log, vault access log, view-as sessions and AI spending-cap events are kept 7 years per row. The audit log refuses any removal younger than 7 years, even if the setting is shortened. | Attorney, accountant | To review |
| Project data period | A past client's files, approvals, messages, results, run logs, bookings, people and accounts are deleted 730 days (2 years) after the work ended; a lead who never bought, 2 years after their last sign-in or message. | Attorney | To review |
| When work "ends" | The daily job marks a client "past" when it has had projects, all are done, there is no active care plan, no quote waiting for an answer and no confirmed session ahead. The end date is the day the job notices (at most a day late). New work after that turns it back into a client and clears the date. | Attorney | To review |
| Warning | Project and lead data: the company's Owners (or the lead) get an email and a portal alert 30 days before deletion, which cannot be switched off. Saved logins: warned the day work ends (30-day period). Records and the audit trail: no client is told; superadmins get a monthly list. | Attorney | To review |
| Text-message consent | Kept 7 years after the latest event for the phone number is an opt-out. Consent rows of a deleted account whose last event is an opt-in are not yet removed automatically (the deletion date is not recorded). | Attorney | To review |
| Anonymous site chats | Chats and saved plans with no confirmed email, no account and no company are deleted 90 days after the last activity. The AI cost numbers stay, unlinked. | Attorney | To review |
| Hold | A superadmin can put a company on hold (reason required, audited). Nothing of theirs is warned about or deleted, saved logins included. Lifting the hold starts a fresh 30-day warning for anything overdue. | Attorney | To review |
| Early deletion | A superadmin can delete a past client's or lead's project data and saved logins early, on a day within the next 30 days, after the Owner is warned. Records stay. | Attorney | To review |
| Shorter period | A shorter period takes effect 30 days after the change, so it never deletes without a fresh 30-day warning. A longer one applies at once. | Attorney | To review |
| Pause | A superadmin can pause all deletion (audited). Warnings still go out while paused. | Attorney | To review |
| Company export | The Owner (own company), admins and superadmins can build up to 3 exports a day: one JSON file with projects, approvals (versions, comments, decisions), client-visible messages, the list of files, automations and run logs, value reports, quotes, agreements, invoices, payments, credits and care plans. It never holds saved logins, internal notes, CRM rows or session briefs. File bytes are listed, not copied (the Owner downloads them from Files). The download is a 60-second link and the file is deleted after 7 days. | Attorney | To review |
| Deleted accounts in kept records | When a person's account is deleted, kept records (approval decisions, signatures, consent, audit entries, accepted quotes) lose the link to the account but keep the name or email written at the time. | Attorney | To review |
| Outside services | Stripe, Resend, Twilio, Cal.com and the AI providers keep their own copies; the job only detaches saved cards in Stripe. Each service's own retention setting still needs reviewing for the privacy page. | Attorney | To review |
