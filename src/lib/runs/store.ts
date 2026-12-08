// Database steps for run logging, using the database functions in
// supabase/migrations/20261208000800_vault_and_runs.sql.
import "server-only";
import type { RpcClient } from "../vault/service";
import type { RunStore } from "./ingest";
import { newRunToken } from "./token";

// The store POST /api/runs uses. `admin` is the server's secret-key client:
// an automation has no signed-in person, and only the server may look up
// keys and store runs.
export function runStore(admin: RpcClient): RunStore {
  return {
    async lookupKey(keyId) {
      const { data, error } = await admin.rpc("automation_key_lookup", { p_key_id: keyId });
      if (error) throw new Error("key lookup failed");
      const row = (data as { automation_id: string; token_hash: string; status: string }[] | null)?.[0];
      return row ? { automationId: row.automation_id, tokenHash: row.token_hash, status: row.status } : null;
    },
    async recordRun(automationId, report) {
      const { data, error } = await admin.rpc("record_automation_run", {
        p_automation: automationId,
        p_external_id: report.runId,
        p_result: report.result,
        p_tasks_done: report.tasksDone,
        p_started_at: report.startedAt,
        p_finished_at: report.finishedAt,
      });
      const row = (data as { run_id: string; duplicate: boolean }[] | null)?.[0];
      if (error || !row) throw new Error("storing the run failed");
      return { runId: row.run_id, duplicate: row.duplicate };
    },
  };
}

// A team member issues (or replaces) an automation's reporting key. `db` is
// their own signed-in client: the database checks projects.manage. Returns
// the full key ONCE, to show on screen and paste into the automation; it is
// never stored or logged. Null if not allowed.
export async function issueRunToken(db: RpcClient, automationId: string): Promise<string | null> {
  const { keyId, token, tokenHash } = newRunToken();
  const { error } = await db.rpc("issue_automation_key", {
    p_automation: automationId,
    p_key_id: keyId,
    p_token_hash: tokenHash,
  });
  return error ? null : token;
}
