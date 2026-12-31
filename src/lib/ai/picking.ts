// Which model answers, as a plain function (tests/ai-rules.test.ts and
// tests/ai-split.test.ts).
//
// The rules (Build spec, flow 11 steps 2, 10 and 11, and "AI specifics"):
//   1. A conversation keeps the model picked when it started, so every later
//      reply uses the same model (only the backup may stand in for a reply).
//      This is what makes a split test "sticky": the side a conversation was
//      placed on is saved on it and never picked again.
//   2. A practice run uses the model the superadmin chose for it.
//   3. From the saver point, a new conversation uses the saver model instead,
//      unless the job is flagged "keep own model when saver is on".
//   4. While a split test runs for the job, a new conversation is placed on
//      model A or model B by hashing its id against the test's share. The
//      test pauses (nobody is placed) while the saver is on. (While the AI is
//      paused at the cap, no call is made at all: src/lib/ai/run.ts.)
//   5. Otherwise a new conversation uses the job's model from
//      llm_assignments, or the fallback default in ai_settings.
//   6. The backup is the job's backup, or the settings' fallback backup when
//      the job has none. A backup equal to the main model is no backup.
import { createHash } from "node:crypto";
import { AI_JOBS, type AiJob } from "./jobs";

export type Assignment = {
  model_id: string | null;
  backup_model_id: string | null;
  keep_own_on_saver: boolean;
};

// The ids of the models the jobs use, the most important first: every job's
// own model in the order of AI_JOBS (the website chat leads), then the backups.
// The key test uses it to choose which model to try (src/lib/ai/run.ts).
export function modelsInUse(rows: { job: AiJob; model_id: string | null; backup_model_id: string | null }[]): string[] {
  const inOrder = [...rows].sort((a, b) => AI_JOBS.indexOf(a.job) - AI_JOBS.indexOf(b.job));
  return [...inOrder.map((r) => r.model_id), ...inOrder.map((r) => r.backup_model_id)].filter((id) => id !== null);
}

export type PickSettings = {
  default_model_id: string;
  backup_model_id: string | null;
  saver_model_id: string;
};

// The conversation being continued, if any: the model saved on it.
export type SavedChoice = { model_id: string; saver: boolean };

// The split test running for the job, if any (public.ai_experiments).
export type RunningExperiment = {
  id: string;
  model_a_id: string;
  model_b_id: string;
  share_b_percent: number;   // 1 to 99: the share of new conversations sent to B
};

export type Arm = "a" | "b";

export type Pick = {
  modelId: string;
  backupModelId: string | null;
  saver: boolean;                 // the saver model was picked
  experimentId: string | null;    // the split test that placed this conversation
  arm: Arm | null;                // and on which side
};

// The side of a split test a conversation goes to. The same test and
// conversation always give the same side (no randomness, nothing stored
// before the choice): the first 4 bytes of SHA-256("<test id>:<conversation
// id>") as a number from 0 to 99, below the share means B. Mixing in the
// test's id means a new test splits the conversations afresh.
export function splitArm(experimentId: string, conversationId: string, shareBPercent: number): Arm {
  const digest = createHash("sha256").update(`${experimentId}:${conversationId}`).digest();
  const bucket = digest.readUInt32BE(0) % 100;
  return bucket < shareBPercent ? "b" : "a";
}

export function pickModel(input: {
  assignment: Assignment | null;
  settings: PickSettings;
  saverOn: boolean;
  saved?: SavedChoice | null;
  // For a NEW conversation: its id (made before it is saved, so it can be
  // hashed) and the job's running split test, if any.
  conversationId?: string;
  experiment?: RunningExperiment | null;
  // A practice run: the model the superadmin chose.
  practiceModelId?: string | null;
}): Pick {
  const { assignment, settings, saverOn, saved, conversationId, experiment, practiceModelId } = input;
  const own = assignment?.model_id ?? settings.default_model_id;
  const backup = assignment?.backup_model_id ?? settings.backup_model_id;

  let modelId: string;
  let saver = false;
  let experimentId: string | null = null;
  let arm: Arm | null = null;
  if (saved) {
    // Rule 1: the choice saved on the conversation.
    modelId = saved.model_id;
    saver = saved.saver;
  } else if (practiceModelId) {
    // Rule 2.
    modelId = practiceModelId;
  } else if (saverOn && !assignment?.keep_own_on_saver) {
    // Rule 3.
    modelId = settings.saver_model_id;
    saver = true;
  } else if (experiment && !saverOn && conversationId) {
    // Rule 4. (Saver on with "keep own model" also pauses the test: the job
    // simply keeps its own model, rule 5.)
    arm = splitArm(experiment.id, conversationId, experiment.share_b_percent);
    modelId = arm === "b" ? experiment.model_b_id : experiment.model_a_id;
    experimentId = experiment.id;
  } else {
    // Rule 5.
    modelId = own;
  }
  return { modelId, backupModelId: backup && backup !== modelId ? backup : null, saver, experimentId, arm };
}
