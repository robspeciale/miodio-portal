// The short messages the pipeline pages show after a change ("Card moved.",
// "A reason is needed..."). The actions in ./actions.ts put one of these keys
// in the page address (?ok=... or ?error=...); the pages show the matching
// words from messages/en.json (pipeline.notices). Only keys on these lists are
// ever shown, so a hand-typed address cannot make a page say anything else.
export const PIPELINE_OK = [
  "moved", "won", "lost", "ownerSet", "stageAdded", "stageSaved", "stageMoved", "stageDeleted",
] as const;
export const PIPELINE_ERRORS = [
  "notAllowed", "invalid", "reasonNeeded", "rule", "stageInUse", "stageProtected", "generic",
] as const;

export type PipelineOk = (typeof PIPELINE_OK)[number];
export type PipelineError = (typeof PIPELINE_ERRORS)[number];

// Reads ?ok= and ?error= from a page's search params, keeping only known keys.
export function readPipelineNotices(params: Record<string, string | string[] | undefined>) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return {
    ok: PIPELINE_OK.find((k) => k === one(params.ok)),
    error: PIPELINE_ERRORS.find((k) => k === one(params.error)),
  };
}
