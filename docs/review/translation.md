# Translation (Spanish first): choices for professional review

Every legal, wording or data choice made while building the translation
workflow (stage 3). The lead merges these rows into
`docs/professional-review.md`.

**Provenance of `messages/es.json`: drafted by AI, needs a native-speaker
review.** The first version (802 of about 3,000 texts: the client-facing
areas) was written by the AI coding assistant during the build, not by a
person and not through the portal's own AI job. Nothing in it has been
checked by a native speaker yet. Areas not in the file (mostly team-only
screens) show in English.

| Area | Choice made | Reviewer | Status |
|------|-------------|----------|--------|
| Spanish wording | `messages/es.json` (first version) was drafted by AI and needs a native-speaker review before Spanish is offered to clients. Style chosen: neutral Latin American Spanish, informal "tú", US number and money formats kept as in English ($1,000). Product and company names stay in English (MioDio, MioDio Command Center, Strategy Session, AI Fibers). Review it in Team > Content > Translations or directly in the file, then run `node --experimental-strip-types scripts/i18n-sources.ts es`. | Native Spanish speaker | To review |
| E-signature consent in Spanish | The e-signature consent (`agreements.consent.*`) and the sign screen are translated. If a client signs in Spanish, the consent they agree to is the Spanish wording, while the agreement text itself (from the contract templates) stays English and the consent version number is the same as the English one. An attorney should confirm whether a Spanish consent needs its own version number, and whether a Spanish-speaking client may sign an English-only agreement. Until then, Spanish could be held back from clients who sign agreements. | Attorney | To review |
| Legal and billing wording | Billing, referral-reward and vault (security) texts are translated with the meaning kept word for word; none adds or changes a promise. They still need a check by someone who reads both languages, because a mistranslated rule (refunds, reward holds, who can pay) would mislead a client. | Native Spanish speaker + Attorney | To review |
| Emails and alerts stay English | No email or alert in the portal takes the recipient's language yet: every email template and alert text is built with a fixed English translator (`createTranslator({ locale: "en" })`) in src/lib/email/templates/*, src/lib/billing/emails.ts, src/lib/agreements/email.ts, src/lib/payouts/emails.ts, src/lib/billing/alerts.ts, src/lib/referrals/alerts.ts, src/lib/payouts/alerts.ts, src/lib/ai/alerts.ts, src/lib/retention/*, src/lib/assistant/answer.ts (server texts), and the help/value-report emails. The person's saved language (user_settings.language) is now stored, so a later change can pick it up. The language settings page tells people this. | Owner | To review |
| Only approved texts are shown | AI drafts are never shown to clients. A person with content.manage (admin or superadmin) approves each screen text or help page. The AI drafts go through the price guard (no dollar amount that is not in the English) and the placeholder check; a text that fails twice is left out of the draft (a person translates it) instead of being replaced by the fixed "the team quotes it" line, because that line would make no sense as a screen text. Each price-guard failure writes an audit entry (`translation.price_guard`) with the text's key only. | Owner | To review |
| Help pages in Spanish | A Spanish help page has the same address (slug) as the English one. Until one is approved, Spanish readers see the English page, and the AI Assistant answers Spanish writers from English pages when no Spanish page matches. Drafting a published Spanish page again with the AI takes it back to draft (readers see English) until approved. | Owner | To review |
| Language choice is remembered | The choice is saved in the person's settings (user_settings.language) and a one-year "locale" cookie on the device. On a new device the portal copies the saved choice into the cookie once. On a shared computer the cookie stays after sign-out, so the next person sees the last language until they pick theirs (sign-out is owned by another team and was not changed). | Owner | To review |
