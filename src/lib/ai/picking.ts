// Which model answers, as a plain function (tests/ai-picking.test.ts).
//
// The rules (Build spec, flow 11 step 2 and "AI specifics"):
//   1. A conversation keeps the model picked when it started, so every later
//      reply uses the same model (only the backup may stand in for a reply).
//   2. A new conversation uses the job's model from llm_assignments, or the
//      fallback default in ai_settings when the job has none.
//   3. From the saver point, a new conversation uses the saver model instead,
//      unless the job is flagged "keep own model when saver is on".
//   4. The backup is the job's backup, or the settings' fallback backup when
//      the job has none. A backup equal to the main model is no backup.

export type Assignment = {
  model_id: string | null;
  backup_model_id: string | null;
  keep_own_on_saver: boolean;
};

export type PickSettings = {
  default_model_id: string;
  backup_model_id: string | null;
  saver_model_id: string;
};

// The conversation being continued, if any: the model saved on it.
export type SavedChoice = { model_id: string; saver: boolean };

export type Pick = {
  modelId: string;
  backupModelId: string | null;
  saver: boolean;       // the saver model was picked
};

export function pickModel(input: {
  assignment: Assignment | null;
  settings: PickSettings;
  saverOn: boolean;
  saved?: SavedChoice | null;
}): Pick {
  const { assignment, settings, saverOn, saved } = input;
  const own = assignment?.model_id ?? settings.default_model_id;
  const backup = assignment?.backup_model_id ?? settings.backup_model_id;

  let modelId: string;
  let saver = false;
  if (saved) {
    // Rule 1: the choice saved on the conversation.
    modelId = saved.model_id;
    saver = saved.saver;
  } else if (saverOn && !assignment?.keep_own_on_saver) {
    // Rule 3.
    modelId = settings.saver_model_id;
    saver = true;
  } else {
    // Rule 2.
    modelId = own;
  }
  return { modelId, backupModelId: backup && backup !== modelId ? backup : null, saver };
}
