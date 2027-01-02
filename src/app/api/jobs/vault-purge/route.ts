// GET /api/jobs/vault-purge: once a day, deletes every saved login whose own
// end date has passed: 30 days after its work and any care plan ended, with
// the warning sent 30 days before (the database checks the dates itself: public.vault_purge_expired, through purgeExpiredLogins in
// src/lib/vault/service.ts).
//
// Called by Vercel Cron (vercel.json), with "Authorization: Bearer
// <CRON_SECRET>" (src/lib/jobs/cron-auth.ts). Anyone else gets 401.
// Safe to run twice: a second run finds nothing left to delete.
// Answers: 200 { ok: true, deleted } | 401 | 503 (server key missing) | 500.
import { isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { purgeExpiredLogins } from "@/lib/vault/service";

export async function GET(request: Request) {
  if (!isCronRequest(request)) return jobAnswer(401, { ok: false, error: "unauthorized" });
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return jobAnswer(503, { ok: false, error: "unavailable" });
  }
  const result = await purgeExpiredLogins(admin);
  if (!result.ok) {
    console.error("vault purge job failed", result.code);
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
  return jobAnswer(200, { ok: true, deleted: result.value });
}
