// GET /api/jobs/calendar: every 15 minutes, keeps the booking calendar and
// Google Calendar the same and emails the reminders that are due. The work:
// sync() in src/lib/calendar/service.ts.
//
// Called by Vercel with "Authorization: Bearer <CRON_SECRET>"
// (src/lib/jobs/cron-auth.ts), from "schedules" in vercel.json: Vercel
// Schedules may run every 15 minutes on the Hobby plan, the older "crons"
// only once a day (https://vercel.com/docs/schedules, read December 24, 2026).
// Safe to run twice: a reminder is marked once sent and carries a key that
// makes the email service drop a repeat.
// Answers: 200 { ok, sent, reminders } | 401 | 503 (not set up) | 500.
import { isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { googleSettings } from "@/lib/calendar/google";
import { realCalendar } from "@/lib/calendar/real";

export async function GET(request: Request) {
  if (!isCronRequest(request)) return jobAnswer(401, { ok: false, error: "unauthorized" });
  if (!googleSettings()) return jobAnswer(503, { ok: false, error: "unavailable" });
  try {
    return jobAnswer(200, { ok: true, ...(await realCalendar().sync()) });
  } catch (error) {
    console.error("calendar job failed", (error as { code?: string })?.code ?? "unknown");
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
}
