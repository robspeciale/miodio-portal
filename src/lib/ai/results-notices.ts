// The short messages the Split tests and Practice screens show after a
// change. Actions put one of these keys in the page address (?ok=... or
// ?error=...); pages show the matching words from messages/en.json
// (aiResults.notices). Only keys on these lists are ever shown.
export const RESULTS_OK_KEYS = ["testStarted", "testEnded", "testEndedWinner", "setSaved", "setRemoved"] as const;
export const RESULTS_ERROR_KEYS = [
  "notAllowed", "invalid", "alreadyRunning", "notConfigured", "noInstructions", "generic",
] as const;

export type ResultsOkKey = (typeof RESULTS_OK_KEYS)[number];
export type ResultsErrorKey = (typeof RESULTS_ERROR_KEYS)[number];

export function readResultsNotices(params: Record<string, string | string[] | undefined>) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return {
    ok: RESULTS_OK_KEYS.find((k) => k === one(params.ok)),
    error: RESULTS_ERROR_KEYS.find((k) => k === one(params.error)),
  };
}
