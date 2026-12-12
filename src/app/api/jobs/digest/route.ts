// GET /api/jobs/digest: sends the daily digest emails (one summary email
// with every alert a person chose to get "in a daily digest").
//
// Called by Vercel Cron (vercel.json), with "Authorization: Bearer
// <CRON_SECRET>" (src/lib/jobs/cron-auth.ts). Anyone else gets 401.
//
// How often it runs:
//   * Today (Vercel Hobby plan): once a day, because Hobby allows cron jobs
//     only once a day (https://vercel.com/docs/cron-jobs/usage-and-pricing).
//     Each run then sends EVERY waiting digest, whatever hour each person
//     chose, so nobody's digest is skipped.
//   * On Vercel Pro: change the schedule in vercel.json to "0 * * * *"
//     (every hour). Vercel names the schedule that called it in the header
//     "x-vercel-cron-schedule"; with the hourly schedule, each run sends only
//     the digests of people whose chosen hour it is now, in their time zone.
// Safe to run twice: each sent alert is marked sent, and Resend sends a
// repeated digest only once (same idempotency key).
// Answers: 200 { ok: true, people } | 401 | 503 (server key missing) | 500.
import { HOURLY_SCHEDULE, isCronRequest, jobAnswer } from "@/lib/jobs/cron-auth";
import { sendDueDigests } from "@/lib/notifications/notify";
import { supabaseStore } from "@/lib/notifications/store";
import { errorCode } from "@/lib/alerts/dispatch";

export async function GET(request: Request) {
  if (!isCronRequest(request)) return jobAnswer(401, { ok: false, error: "unauthorized" });
  let store;
  try {
    store = supabaseStore();
  } catch {
    return jobAnswer(503, { ok: false, error: "unavailable" });
  }
  const hourly = request.headers.get("x-vercel-cron-schedule") === HOURLY_SCHEDULE;
  try {
    const people = await sendDueDigests(new Date(), store, { anyHour: !hourly });
    return jobAnswer(200, { ok: true, people });
  } catch (error) {
    console.error("digest job failed", errorCode(error));
    return jobAnswer(500, { ok: false, error: "server_error" });
  }
}
