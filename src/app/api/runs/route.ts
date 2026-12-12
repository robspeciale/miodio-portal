// POST /api/runs: an automation reports one run.
//
//   curl -X POST https://portal.miodiollc.com/api/runs \
//     -H "Authorization: Bearer mdr_..." -H "Content-Type: application/json" \
//     -d '{"run_id":"2026-12-08-0900","result":"success","tasks_done":42}'
//
// The steps and the rules are in src/lib/runs/ingest.ts; this file only
// connects them to the database. (src/proxy.ts does not run for /api paths,
// so no sign-in redirect gets in the way.)
import { handleRunReport } from "@/lib/runs/ingest";
import { runStore } from "@/lib/runs/store";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(request: Request) {
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    // The server's Supabase key is not set: say so without details.
    return Response.json({ error: "unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
  return handleRunReport(request, runStore(admin));
}
