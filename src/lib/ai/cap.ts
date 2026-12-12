// The monthly spending cap, as plain functions with no database or network,
// so each rule can be tested alone (tests/ai-cap.test.ts).
//
// The rules (Build spec, flow 11 steps 3, 7 and 8):
//   * the month is the calendar month in UTC;
//   * from the saver point (80% of the cap to start) NEW conversations use the
//     saver model, unless the job is flagged to keep its own;
//   * at 100% of the cap no call is made ("paused");
//   * crossing an alert point (50% and 80% to start) alerts the superadmins,
//     once a month each;
//   * a daily job projects the month's total from the pace so far and alerts
//     once if it points past the cap.
// Every event is recorded once a month (public.ai_cap_events); the list of
// those already recorded comes with the month's running total.
import { centsToMicro } from "./cost";

// The parts of public.ai_settings the cap needs.
export type CapSettings = {
  monthly_cap_cents: number;
  alert_percents: number[];
  saver_percent: number;
};

// The cap events (same list as the database's check on ai_cap_events.event).
export type CapEvent = `alert_${number}` | "saver_on" | "paused" | "resumed" | "projected_over";

// The first day of the month `now` is in, in UTC, as "YYYY-MM-DD"
// (ai_monthly_spend.month).
export function monthOf(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

// Has spending reached the given percent of the cap?
const reached = (spendMicro: number, s: CapSettings, percent: number) =>
  spendMicro * 100 >= centsToMicro(s.monthly_cap_cents) * percent;

// At 100% of the cap no AI call is made.
export const isPaused = (spendMicro: number, s: CapSettings) => reached(spendMicro, s, 100);

// From the saver point new conversations use the saver model.
export const isSaverOn = (spendMicro: number, s: CapSettings) => reached(spendMicro, s, s.saver_percent);

// The events spending has reached that were not recorded yet this month,
// lowest first. `fired` is ai_monthly_spend.events.
export function eventsDue(spendMicro: number, s: CapSettings, fired: readonly string[]): CapEvent[] {
  const due: CapEvent[] = [];
  for (const p of [...s.alert_percents].sort((a, b) => a - b)) {
    if (reached(spendMicro, s, p)) due.push(`alert_${p}`);
  }
  if (isSaverOn(spendMicro, s)) due.push("saver_on");
  if (isPaused(spendMicro, s)) due.push("paused");
  return due.filter((e) => !fired.includes(e));
}

// The events that alert the superadmins by email and push. The saver
// switching on is recorded but sends nothing of its own: it happens at the
// 80% alert point, which already alerted.
export const ALERTING: readonly string[] = ["paused", "projected_over"];
export const alertsSuperadmins = (event: string) => event.startsWith("alert_") || ALERTING.includes(event);

// The month's projected total from the pace so far: spend so far divided by
// the share of the month gone by. The first day counts as a whole day, so
// one early call cannot project a huge total from a few minutes of pace.
export function projectMonth(spendMicro: number, now: Date): number {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const day = 24 * 60 * 60 * 1000;
  const elapsed = Math.max(now.getTime() - start, day);
  return Math.round((spendMicro * (end - start)) / elapsed);
}

// Does the projection point past the cap?
export const projectedOver = (spendMicro: number, s: CapSettings, now: Date) =>
  projectMonth(spendMicro, now) > centsToMicro(s.monthly_cap_cents);
