# Review items: AI foundation (stage 2)

Choices made while building provider keys, model choice, the cost log and the
monthly spending cap. The lead merges these rows into docs/professional-review.md.

| Area | Choice made | Reviewer | Status |
|------|-------------|----------|--------|
| Data sent to AI providers | Client and visitor text is sent to Anthropic, OpenAI and Google over their paid APIs, which each say they do not train on paid API data. A job can fail over to a different company's model (for example GPT-6.2 Sol to Gemini 4 Hydrogen), so one conversation may reach two providers. The privacy policy should name all three as processors. | Attorney | To review |
| Provider data retention | The portal keeps no copy of prompts in the providers' systems on purpose, but each provider keeps its own logs for its own period (not changed here; Build spec stage 3 reviews each service's retention setting). | Attorney | To review |
| Provider keys at rest | API keys are sealed with the vault's hybrid ML-KEM-768 + X25519 key and AES-256-GCM. Opening a key for each AI call means the server that makes AI calls also holds VAULT_SECRET_KEY, not only the vault's reveal step as the Build spec first described. | Attorney (security) | To review |
| AI cost records | Every AI call is recorded with its cost in millionths of a dollar (a single call costs a fraction of a cent); the monthly cap and per-conversation limit are whole cents. Costs are our own estimate from list prices, not the provider's invoice (the bill check comes in stage 3). Anthropic's cache-write surcharge is costed at the normal input price. | Accountant | To review |
| Cost and cap events kept | ai_usage, ai_conversations and ai_cap_events keep no personal text: only job, model, token counts, cost and links that become empty when the chat or company is deleted. ai_cap_events is in the 7-year audit-trail class. | Attorney | To review |
| Spending alerts | Alerts go to every team member holding llm.manage (the superadmins) as a "billing" alert: always in the portal and by email by default; push only if the person turned push on for billing alerts. | Owner | To review |
