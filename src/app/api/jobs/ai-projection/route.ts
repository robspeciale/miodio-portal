// GET /api/jobs/ai-projection: once a day, projects this month's AI spending
// from the pace so far. When the projection points past the monthly cap, it
// records "projected_over" and alerts the superadmins, once a month
// (checkProjection in src/lib/ai/run.ts; Build spec, flow 11 step 8).
//
// Called by Vercel Cron (vercel.json), with "Authorization: Bearer
// <CRON_SECRET>" (src/lib/jobs/cron-auth.ts). Anyone else gets 401.
// Safe to run twice: the event is recorded once a month.
// Answers: 200 { ok: true, projectedMicroUsd, alerted } | 401 | 503 | 500.
import { isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { realAiDeps } from "@/lib/ai/store";
import { checkProjection } from "@/lib/ai/run";

export async function GET(request: Request) {
  if (!isCronRequest(request)) return jobAnswer(401, { ok: false, error: "unauthorized" });
  let deps;
  try {
    deps = realAiDeps();
  } catch {
    return jobAnswer(503, { ok: false, error: "unavailable" });
  }
  try {
    const result = await checkProjection(deps);
    return jobAnswer(200, { ok: true, projectedMicroUsd: result.projectedMicro, alerted: result.alerted });
  } catch {
    console.error("ai projection job failed");
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
}
