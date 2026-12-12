// The short messages the AI screens show after a change. Actions put one of
// these keys in the page address (?ok=... or ?error=...); pages show the
// matching words from messages/en.json (ai.notices). Only keys on these
// lists are ever shown, so a hand-typed address cannot make a page say
// anything else.
export const AI_OK_KEYS = ["keyAdded", "keyReplaced", "keyRemoved", "pricesSaved", "assignmentSaved", "settingsSaved"] as const;
export const AI_ERROR_KEYS = ["notAllowed", "invalid", "keyFailed", "notConfigured", "generic"] as const;

export type AiOkKey = (typeof AI_OK_KEYS)[number];
export type AiErrorKey = (typeof AI_ERROR_KEYS)[number];

export function readAiNotices(params: Record<string, string | string[] | undefined>) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return {
    ok: AI_OK_KEYS.find((k) => k === one(params.ok)),
    error: AI_ERROR_KEYS.find((k) => k === one(params.error)),
  };
}
