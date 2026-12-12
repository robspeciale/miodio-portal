# Review items: new-work interview and AI quote drafts (stage 2)

Choices made while building "Request new work" (the client's AI interview)
and the AI quote draft. The lead merges these rows into
docs/professional-review.md.

| Area | Choice made | Reviewer | Status |
|------|-------------|----------|--------|
| Prices shown to clients | The interview never shows the client any price, not even a listed catalog price: its price guard allows only amounts the client typed. The proposed offer is shown by name with "the team prices it and sends you a quote". Prices reach the client only on a quote a person priced, approved and sent. | Owner | To review |
| AI-drafted quote wording | The AI's scope of work and line descriptions are saved as an `ai_draft` quote that only staff see. A staff member edits it and prices every quoted line; an admin or superadmin approves and sends it (the existing quote rules). The AI writes "To confirm" items instead of guessing. Whether the scope wording needs any standard exclusions or disclaimers before it reaches a client is for the attorney. | Attorney | To review |
| Deposit share of a drafted quote | A quote drafted from a request takes the smallest deposit share among its lines' offers (40% when it includes Custom Software, 50% for AI Fibers and packages, 50% with no lines). Staff can change it before approval. | Accountant | To review |
| Client data sent to AI providers | The client's interview answers and draft scope are sent to the AI provider of the "new_work_interview" and "quote_draft" jobs (same processors as listed in docs/review/ai.md). The interview asks clients not to share passwords and points them to the Vault. | Attorney | To review |
| Keeping the interview | The full interview transcript (newest 200 lines) and the draft scope are kept on the request for as long as the company's data is kept; they are hidden in the audit log. No separate deletion period was added (stage 3 retention covers it). | Attorney | To review |
