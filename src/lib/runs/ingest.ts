// What POST /api/runs does, step by step. Kept apart from the route file and
// from the database code (store.ts) so it can be tested without Supabase.
//
//   1. The automation's key (Authorization: Bearer mdr_...) is checked first,
//      before the body is even read. Unknown key and wrong key get the same
//      answer, so the reply never tells which part was wrong.
//   2. The body must be JSON, at most 2 KB, with only the allowed fields
//      (src/lib/runs/validate.ts).
//   3. The run is stored. A report sent twice is stored once and answered
//      with duplicate: true, so an automation can safely retry.
// Replies never repeat what was sent, and nothing from the request is logged.
import { secretMatches, tokenFromHeader } from "./token";
import { parseRunReport, readCappedBody, type RunReport } from "./validate";

// The database steps, provided by store.ts (or by a test).
export type RunStore = {
  // The key row for a key id, or null if there is none.
  lookupKey(keyId: string): Promise<{ automationId: string; tokenHash: string; status: string } | null>;
  // Stores one run; duplicate is true when this run_id was already stored.
  recordRun(automationId: string, report: RunReport): Promise<{ runId: string; duplicate: boolean }>;
};

// A JSON reply that no browser or proxy keeps a copy of.
const reply = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function handleRunReport(request: Request, store: RunStore): Promise<Response> {
  // 1. Who is reporting?
  const token = tokenFromHeader(request.headers.get("authorization"));
  if (!token) return reply(401, { error: "unauthorized" });
  let key;
  try {
    key = await store.lookupKey(token.keyId);
  } catch {
    return reply(500, { error: "server_error" });
  }
  // Always runs the comparison, even for an unknown key id (constant time).
  if (!secretMatches(token.secret, key?.tokenHash ?? null) || !key) {
    return reply(401, { error: "unauthorized" });
  }
  if (key.status === "retired") return reply(403, { error: "automation_retired" });

  // 2. What is reported?
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json(\s*;|$)/i.test(type)) return reply(415, { error: "json_required" });
  const text = await readCappedBody(request);
  if (text === null) return reply(413, { error: "too_large" });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return reply(400, { error: "invalid_json" });
  }
  const parsed = parseRunReport(raw);
  if (!parsed.ok) return reply(400, { error: "invalid_field", field: parsed.field });

  // 3. Store it.
  try {
    const saved = await store.recordRun(key.automationId, parsed.report);
    return reply(saved.duplicate ? 200 : 201, { run_id: saved.runId, duplicate: saved.duplicate });
  } catch {
    return reply(500, { error: "server_error" });
  }
}
