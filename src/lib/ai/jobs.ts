// The AI jobs and providers the portal knows, as fixed lists. The database
// holds the same lists (migration 20261212102000_ai_foundation.sql), so a
// new entry must be added in both places. No server-only import here: the
// screens use these names too.

// The jobs that run on a model (llm_assignments has one row for each):
//   intake_chat         the site's Intake Chat
//   session_brief       the brief written for the session host after a chat
//   assistant           the AI Assistant in client threads
//   new_work_interview  the interview for a new-work request
//   quote_draft         a quote draft for staff to review
//   background          small background jobs (tagging, short summaries)
//   translation         draft translations of screen texts and help pages,
//                       for the team to review (src/lib/translation)
export const AI_JOBS = [
  "intake_chat", "session_brief", "assistant", "new_work_interview", "quote_draft", "background", "translation",
] as const;
export type AiJob = (typeof AI_JOBS)[number];

// Jobs that appear in the cost log: the ones above, plus the tiny call that
// checks a new provider key before it is saved.
export const USAGE_JOBS = [...AI_JOBS, "key_test"] as const;
export type UsageJob = (typeof USAGE_JOBS)[number];

// The AI companies the portal has an adapter for (src/lib/ai/providers.ts).
export const AI_PROVIDERS = ["anthropic", "openai", "google"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const isAiJob = (v: unknown): v is AiJob => typeof v === "string" && (AI_JOBS as readonly string[]).includes(v);
export const isUsageJob = (v: unknown): v is UsageJob =>
  typeof v === "string" && (USAGE_JOBS as readonly string[]).includes(v);
export const isAiProvider = (v: unknown): v is AiProvider =>
  typeof v === "string" && (AI_PROVIDERS as readonly string[]).includes(v);
