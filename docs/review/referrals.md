# Review items: client referrals (stage 2)

Choices made while building client referrals that earn MioDio credit, and
the reward settings (migration `supabase/migrations/20261212109000_referrals.sql`,
code in `src/lib/referrals/`). Partners, cash payouts and W-9 forms come in
stage 3; the tables are already shaped for them. The lead merges these rows
into `docs/professional-review.md`.

| Area | Choice made | Reviewer | Status |
|------|-------------|----------|--------|
| Program terms | There are no written referral terms yet. The "Refer and earn" screen states the reward rates and that rewards become credit after a 30-day hold, but no terms are shown or accepted (`referrers.terms_accepted_at` exists and stays empty). Terms should cover: who may refer, one referrer per client, self-referral, how rewards are worked out, holds, reversals, credit with no cash value, changes to the program, and ending it. | Attorney | To review |
| Rewards are credit, not cash | Client rewards are MioDio credit (a `credits` row of kind `referral`) to spend on future invoices. Credit has no cash value, no end date, and is not paid out on leaving. | Attorney, accountant | To review |
| Tax treatment of credit rewards | Credit is recorded at its face value in cents. No 1099 or W-9 is collected for credit rewards (stage 3 handles cash for partners). Whether referral credit counts as income to the referrer, or as a discount/marketing cost to MioDio, is not decided in code. | Accountant | To review |
| 30-day hold | A reward stays "pending" for 30 days after the referred client's payment (setting `referrals.hold_days`), then the daily job turns it into credit. A refund in full or a lost dispute during the hold cancels it. | Owner, accountant | To review |
| Refunds after the credit is used | A refund in full or a lost dispute after the hold reverses the reward. Unused credit is voided; if the credit was already spent, the portal records an audit event (`referrals.reversal_credit_used`) and the team settles it by hand. A partial refund never reverses automatically; the team decides. | Attorney, accountant | To review |
| Strategy Session then build | The session earns on its $1,500 only (10%, $150). When the session fee is credited to the build within 30 days, the session reward counts toward the build's flat reward (MCC Full earns $500 in all, not $650). A percentage reward is taken after the credit. | Owner | To review |
| Upgrades | A client who moves from MCC Starter to MCC Full earns the referrer only the difference between the two flat rates, when the rule's period still covers the second order. | Owner | To review |
| Expense lines | On-site travel and other expense lines never earn. Sales tax is never part of the amount a percentage is taken from. | Accountant | To review |
| Self-referral | A referral is refused when the referred person signs in with an account that belongs to the referrer's company, or registers their own email. | Attorney | To review |
| Shared email domain | A referred company whose email domain matches the referrer's is held for the team to approve or reject. Free webmail domains (Gmail, Outlook, Yahoo, iCloud, Proton and similar; list in `private.referral_common_domain`) do not trigger the hold. | Owner | To review |
| Already in the pipeline | A registered lead or a sign-up is not credited to a referrer when MioDio already knows the email (an account, an intake chat, or a booked session). The referrer sees "This company is already in touch with MioDio." and no other detail. | Attorney | To review |
| Registering a lead | A client may register up to 20 leads a day (name, company, email, optional note). The team approves or declines each. An approved lead is reserved for that referrer for 90 days (setting `referrals.reservation_days`) and can be renewed by the team. Approving creates a lead company in the CRM with source "referral". | Owner, attorney | To review |
| Privacy of referred people | Referrers see only the referred person's first name and a status (registered, under review, joined, client, ended), never their company, email or what they bought. Reward alerts to the referrer carry no amount or client detail. Names, emails and notes are kept out of the audit log (redacted columns). | Attorney | To review |
| Click records | Each visit with a code stores the code, the landing page path and the time; no IP address, cookie or device is kept. The site's 90-day cookie and any cookie notice on the site are the site's job. | Attorney | To review |
| Who changes rewards | Only superadmins (`rewards.manage`) change reward rates or settings; every change is written to the audit log. Changes are forward-only: rewards already earned never change; existing referrals keep their rule unless "move existing" is ticked, and then only later payments use the new rule. | Owner | To review |
| Retention | Referral records and rewards follow the 7-year rule for money records. Click records have no deletion job yet (stage 3 retention job). | Attorney, accountant | To review |
