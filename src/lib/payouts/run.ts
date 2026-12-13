// The monthly payout run and the daily sending (Build spec flow 8, steps 8
// to 10 and 17). Called once a day by GET /api/jobs/payouts.
//
//   runPayoutJob(now, deps)
//     1. On the 1st of the month (the 2nd and 3rd catch up after a failed
//        run), BUILD the month's run: for each referrer with payable cash,
//        decidePayout() (./rules.ts) says pay or roll over; each payout is
//        saved by public.payout_create, which checks the rules again. If any
//        payout waits for approval, the superadmins are alerted.
//     2. Every day, SEND the approved payouts that have not gone yet (the
//        ones that went out on their own, and the ones a superadmin approved
//        since). Only when Stripe Global Payouts is switched on (a provider
//        is given); otherwise they simply wait, nothing is lost.
//     3. With the build, the monthly STATEMENTS, claimed once per month so
//        two runs never send them twice.
//   sendOnePayout(id, deps)  step 2 for one payout (also used right after a
//     superadmin approves one).
//
// Safe to run any number of times. Everything outside (database, Stripe,
// alerts, notify) comes in through PayoutDeps, so the tests use pretend
// ones (tests/payouts-run.test.ts). The real ones: ./store.ts.
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import type { AlertEvent } from "../alerts/dispatch";
import type { Email } from "../email/resend";
import { decidePayout, runMonth, statementPeriod, type Candidate, type Decision, type PayoutSettings } from "./rules";
import type { PayoutProvider } from "./provider";
import { monthName, statementEmail, type StatementNumbers } from "./emails";

export type PrepareResult =
  | { send: true; referrer_id: string; net_cents: number; method: "standard" | "instant"; recipient: string }
  | { send: false; reason: "not_approved" | "cancelled" | "no_recipient" | "not_active" };

export interface PayoutDeps {
  settings(): Promise<PayoutSettings>;
  runStart(month: string): Promise<"build" | "done">;
  candidates(): Promise<Candidate[]>;
  createPayout(referrerId: string, month: string, decision: Extract<Decision, { action: "pay" }>): Promise<string>;
  runFinish(month: string): Promise<void>;
  toSend(): Promise<string[]>;
  prepareSend(payoutId: string): Promise<PrepareResult>;
  markSent(payoutId: string, stripePayoutId: string): Promise<void>;
  claimStatements(month: string): Promise<boolean>;
  statementReferrers(): Promise<string[]>;
  statement(referrerId: string, from: Date, to: Date, month: string): Promise<StatementNumbers>;
  people(referrerId: string): Promise<{ userId: string; orgId: string | null; link: string }[]>;
  notify(userId: string, payload: { title: string; body: string; link: string; orgId?: string },
    email: (to: string) => Email): Promise<string | null>;
  alert(event: AlertEvent): void;
  // Stripe Global Payouts, or null while it is not switched on.
  provider: PayoutProvider | null;
}

export type JobResult = {
  built: boolean; payouts: number; waiting: number; skipped: number; failed: number;
  sent: number; sendFailed: number; statements: number; switchedOn: boolean;
};

const t = createTranslator({ locale: "en", messages, namespace: "partners.alerts" });

// The run is built on the 1st; the 2nd and 3rd catch up after a failure.
// (A first deploy in the middle of a month waits for the next 1st.)
export function isRunDay(now: Date): boolean {
  return now.getUTCDate() <= 3;
}

export async function runPayoutJob(now: Date, deps: PayoutDeps): Promise<JobResult> {
  const result: JobResult = {
    built: false, payouts: 0, waiting: 0, skipped: 0, failed: 0, sent: 0, sendFailed: 0, statements: 0,
    switchedOn: deps.provider !== null,
  };
  const month = runMonth(now);

  // 1. Build the month's run.
  if (isRunDay(now) && (await deps.runStart(month)) === "build") {
    const settings = await deps.settings();
    for (const candidate of await deps.candidates()) {
      const decision = decidePayout(candidate, settings);
      if (decision.action === "skip") {
        result.skipped++;
        continue;
      }
      try {
        await deps.createPayout(candidate.referrerId, month, decision);
        result.payouts++;
        if (decision.reasons.length) result.waiting++;
      } catch (error) {
        // One referrer's failure never stops the others; the run stays
        // "not built" so tomorrow's job tries again (payout_create answers
        // the existing payout for the ones already made).
        console.error("payout create failed", (error as { code?: string })?.code ?? "unknown");
        result.failed++;
      }
    }
    if (result.failed === 0) {
      await deps.runFinish(month);
      result.built = true;
    }
    if (result.waiting > 0) deps.alert({ type: "payoutsWaiting" });

    // 3. The statements, once per month.
    if (await deps.claimStatements(month)) result.statements = await sendStatements(month, deps);
  }

  // 2. Send what is approved (only with Stripe switched on).
  if (deps.provider) {
    for (const id of await deps.toSend()) {
      if (await sendOnePayout(id, deps)) result.sent++;
      else result.sendFailed++;
    }
  }
  return result;
}

// Sends one approved payout. True when Stripe accepted it (or there was
// nothing to send any more). A Stripe error leaves it approved: the next
// daily run tries again with the same idempotency key, so it is never paid twice.
export async function sendOnePayout(payoutId: string, deps: Pick<PayoutDeps, "prepareSend" | "markSent" | "alert" | "provider">): Promise<boolean> {
  if (!deps.provider) return false;
  const ready = await deps.prepareSend(payoutId);
  // No bank account yet, or the partner is paused or removed: it waits (false).
  if (!ready.send) return ready.reason !== "no_recipient" && ready.reason !== "not_active";
  try {
    const stripeId = await deps.provider.send({ payoutId, recipientId: ready.recipient, netCents: ready.net_cents, method: ready.method });
    await deps.markSent(payoutId, stripeId);
  } catch (error) {
    console.error("payout send failed", (error as { code?: string; type?: string })?.code ?? "unknown");
    return false;
  }
  deps.alert({ type: "payoutSent", referrerId: ready.referrer_id });
  return true;
}

// The monthly statement to every referrer with any reward: the partner, or
// the client company's people who share the link. Answers how many people got one.
async function sendStatements(month: string, deps: PayoutDeps): Promise<number> {
  const { from, to } = statementPeriod(month);
  const label = monthName(from);
  let reached = 0;
  for (const referrerId of await deps.statementReferrers()) {
    try {
      const numbers = await deps.statement(referrerId, from, to, month);
      for (const p of await deps.people(referrerId)) {
        const id = await deps.notify(
          p.userId,
          { title: t("statement.title"), body: t("statement.body", { month: label }), link: p.link, orgId: p.orgId ?? undefined },
          (address) => statementEmail({ to: address, month: label, link: p.link, numbers,
            idempotencyKey: `statement/${month}/${referrerId}/${p.userId}` }),
        );
        if (id) reached++;
      }
    } catch {
      // No details in the log: they could hold a referrer's numbers.
      console.error("statement failed for one referrer");
    }
  }
  return reached;
}
