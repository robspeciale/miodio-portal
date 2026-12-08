// Who may start a scheduled job: only Vercel Cron, which sends our secret.
//
// Vercel documentation, "Managing Cron Jobs" > "Securing cron jobs"
// (https://vercel.com/docs/cron-jobs/manage-cron-jobs, read December 8, 2026):
// when the project has an environment variable CRON_SECRET, Vercel sends its
// value with every cron call as the header "Authorization: Bearer <value>"
// (a GET request to the path in vercel.json). The job compares the two.
//
// With no CRON_SECRET set, every call is refused: a job must never run for
// whoever finds its address.
import { createHash, timingSafeEqual } from "node:crypto";

export function isCronRequest(request: Request, secret = process.env.CRON_SECRET): boolean {
  const header = request.headers.get("authorization");
  if (!secret || !header) return false;
  // Compare fingerprints of the same length in constant time, so neither the
  // length nor the timing of the answer gives the secret away.
  const sha = (s: string) => createHash("sha256").update(s, "utf8").digest();
  return timingSafeEqual(sha(header), sha(`Bearer ${secret}`));
}

// The answers every job route gives. Never cached.
export const jobAnswer = (status: number, body: object) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

// The digest job's schedule once it runs every hour (Vercel Pro). Vercel
// names the schedule that called a job in the "x-vercel-cron-schedule" header.
export const HOURLY_SCHEDULE = "0 * * * *";
