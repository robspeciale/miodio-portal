# Review items: AI Assistant (stage 2)

Choices made while building the AI Assistant in client threads. The lead
merges these rows into docs/professional-review.md.

| Area | Choice made | Reviewer | Status |
|------|-------------|----------|--------|
| AI disclosure | Every assistant reply carries a visible "AI" badge, and its instructions tell it to say it is an AI when asked. Handoff notices come from "MioDio", not from a person. | Attorney | To review |
| Client data sent to AI providers | To answer, the assistant sends the client's own project names and statuses, milestones, open approval titles and invoice numbers, amounts, statuses and due dates, plus the thread's recent messages (never internal notes), to the AI provider assigned to the "assistant" job (and its backup). The privacy policy should say client portal data may be processed by these providers. | Attorney | To review |
| Who may see what the assistant says | A thread is visible to everyone in the client company. The assistant is only given the sections the person who wrote may see (projects with org.view, approvals with approvals.view, invoices with billing.view), so it cannot reveal invoices to someone without billing rights. | Attorney | To review |
| Price statements | The assistant may repeat listed catalog prices, amounts on the client's own invoices, and amounts the client typed. Any other dollar amount is regenerated once, then replaced by the fixed QUOTED_PRICE_FALLBACK line, an audit entry is written, and the question is handed to a person (reason "price"). It never states a price for AI Fibers or custom software. | Attorney | To review |
| No commitments by the AI | The instructions forbid the assistant from changing anything, promising dates or work, or settling billing disputes, refunds and complaints; those are handed to a person. The assistant's code writes only its own messages, handoffs, its on/off switch in that thread and audit entries. | Attorney | To review |
| Handoff summary retention | Handoff summaries (which may quote the client) are kept with the thread and deleted with it; they are hidden from the audit log. | Attorney | To review |
