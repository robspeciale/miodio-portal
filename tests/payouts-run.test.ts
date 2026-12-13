// Unit tests for the monthly payout job (src/lib/payouts/run.ts), the
// payouts webhook (src/lib/payouts/webhook.ts) and the Stripe Global Payouts
// adapter (src/lib/payouts/provider.ts). No database and no network: the
// job gets pretend deps, and the Stripe library itself is replaced by a
// fake that records the calls, so no money ever moves.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The fake Stripe library: every call is recorded.
const stripeCalls: { fn: string; args: unknown[] }[] = [];
vi.mock("stripe", () => {
  const rec = (fn: string, answer: unknown) => async (...args: unknown[]) => {
    stripeCalls.push({ fn, args });
    return answer;
  };
  class FakeStripe {
    v2 = {
      core: {
        accounts: {
          create: rec("accounts.create", { id: "acct_new" }),
          retrieve: rec("accounts.retrieve", { configuration: { recipient: { capabilities: { bank_accounts: { local: { status: "active" } } } } } }),
        },
        accountLinks: { create: rec("accountLinks.create", { url: "https://connect.stripe.test/setup" }) },
      },
      moneyManagement: {
        outboundPayments: {
          create: rec("outboundPayments.create", { id: "obp_1" }),
          retrieve: rec("outboundPayments.retrieve", { status_details: { failed: { reason: "account_closed" } } }),
        },
      },
    };
    parseEventNotification(raw: string, signature: string) {
      if (signature !== "good") throw new Error("bad signature");
      return JSON.parse(raw);
    }
  }
  return { default: FakeStripe };
});

import { isRunDay, runPayoutJob, sendOnePayout, type PayoutDeps, type PrepareResult } from "../src/lib/payouts/run";
import { processPayoutWebhook, type WebhookDeps } from "../src/lib/payouts/webhook";
import { isPayoutsConfigured, PayoutsNotConfigured, stripePayoutProvider, type PayoutProvider } from "../src/lib/payouts/provider";
import { DEFAULT_PAYOUT_SETTINGS, type Candidate } from "../src/lib/payouts/rules";

const ready = (over: Partial<Candidate> = {}): Candidate => ({
  referrerId: "r1", status: "active", method: "standard", recipientReady: true, hasW9: true, hasPriorPayout: true,
  earnings: [{ id: "e1", amountCents: 6000, flagged: false }], clawbacks: [], ...over,
});

const NUMBERS = {
  earned_cents: 6000, credited_cents: 0, cash_paid_cents: 0, pending_cents: 0, payable_cents: 6000,
  payout_cents: 6000, payout_status: "approved", reward_form: "cash" as const, w9_on_file: true,
};

// Pretend deps that record what the job did.
function fakeDeps(over: Partial<PayoutDeps> = {}) {
  const created: { referrerId: string; month: string; reasons: string[]; amount: number; fee: number }[] = [];
  const sent: string[] = [];
  const alerts: unknown[] = [];
  const notified: string[] = [];
  const provider: PayoutProvider = {
    createRecipient: vi.fn(), onboardingLink: vi.fn(), parseEvent: vi.fn(),
    send: vi.fn(async ({ payoutId }) => `obp_${payoutId}`),
  };
  let claimed = false;
  const deps: PayoutDeps = {
    settings: async () => DEFAULT_PAYOUT_SETTINGS,
    runStart: async () => "build",
    candidates: async () => [ready(), ready({ referrerId: "r2", hasPriorPayout: false }), ready({ referrerId: "r3", hasW9: false })],
    createPayout: async (referrerId, month, d) => {
      created.push({ referrerId, month, reasons: d.reasons, amount: d.amountCents, fee: d.feeCents });
      return `p_${referrerId}`;
    },
    runFinish: vi.fn(async () => undefined),
    toSend: async () => ["p_r1"],
    prepareSend: async (): Promise<PrepareResult> => ({ send: true, referrer_id: "r1", net_cents: 6000, method: "standard", recipient: "acct_1" }),
    markSent: async (id) => {
      sent.push(id);
    },
    claimStatements: async () => {
      if (claimed) return false;
      claimed = true;
      return true;
    },
    statementReferrers: async () => ["r1"],
    statement: async () => NUMBERS,
    people: async () => [{ userId: "u1", orgId: null, link: "/partner" }],
    notify: async (userId) => {
      notified.push(userId);
      return "n1";
    },
    alert: (e) => alerts.push(e),
    provider,
    ...over,
  };
  return { deps, created, sent, alerts, notified, provider };
}

describe("the monthly payout job", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined));

  it("is built on the 1st (the 2nd and 3rd catch up), not later in the month", () => {
    expect(isRunDay(new Date("2027-01-01T09:30:00Z"))).toBe(true);
    expect(isRunDay(new Date("2027-01-03T09:30:00Z"))).toBe(true);
    expect(isRunDay(new Date("2027-01-04T09:30:00Z"))).toBe(false);
  });

  it("on the 1st: one payout per ready referrer, waiting ones flagged, W-9 missing skipped, statements sent, approved sent", async () => {
    const f = fakeDeps();
    const r = await runPayoutJob(new Date("2027-01-01T09:30:00Z"), f.deps);
    expect(f.created).toEqual([
      { referrerId: "r1", month: "2027-01-01", reasons: [], amount: 6000, fee: 0 },
      { referrerId: "r2", month: "2027-01-01", reasons: ["first_payout"], amount: 6000, fee: 0 },
    ]);
    expect(r).toEqual({ built: true, payouts: 2, waiting: 1, skipped: 1, failed: 0, sent: 1, sendFailed: 0, statements: 1, switchedOn: true });
    expect(f.alerts).toContainEqual({ type: "payoutsWaiting" });
    expect(f.alerts).toContainEqual({ type: "payoutSent", referrerId: "r1" });
    expect(f.notified).toEqual(["u1"]);
    expect(f.provider.send).toHaveBeenCalledWith({ payoutId: "p_r1", recipientId: "acct_1", netCents: 6000, method: "standard" });
  });

  it("statements go out once a month, even when the job runs twice", async () => {
    const f = fakeDeps();
    await runPayoutJob(new Date("2027-01-01T09:30:00Z"), f.deps);
    const second = await runPayoutJob(new Date("2027-01-01T12:00:00Z"), f.deps);
    expect(second.statements).toBe(0);
    expect(f.notified).toEqual(["u1"]);
  });

  it("a run already built is not built again; later days only send", async () => {
    const f = fakeDeps({ runStart: async () => "done" });
    const r = await runPayoutJob(new Date("2027-01-02T09:30:00Z"), f.deps);
    expect(f.created).toEqual([]);
    expect(r).toMatchObject({ built: false, payouts: 0, sent: 1, statements: 0 });
    const mid = fakeDeps();
    const r2 = await runPayoutJob(new Date("2027-01-15T09:30:00Z"), mid.deps);
    expect(mid.created).toEqual([]);
    expect(r2).toMatchObject({ built: false, sent: 1 });
  });

  it("payouts not switched on: the run is still built, but nothing is sent to Stripe", async () => {
    const f = fakeDeps({ provider: null });
    const r = await runPayoutJob(new Date("2027-01-01T09:30:00Z"), f.deps);
    expect(r).toMatchObject({ built: true, payouts: 2, sent: 0, switchedOn: false });
    expect(f.sent).toEqual([]);
  });

  it("one failed payout does not stop the others; the run stays unbuilt so tomorrow retries", async () => {
    const f = fakeDeps({
      createPayout: async (referrerId) => {
        if (referrerId === "r1") throw Object.assign(new Error("x"), { code: "23514" });
        return "p_r2";
      },
    });
    const r = await runPayoutJob(new Date("2027-01-01T09:30:00Z"), f.deps);
    expect(r).toMatchObject({ built: false, payouts: 1, failed: 1 });
    expect(f.deps.runFinish).not.toHaveBeenCalled();
  });

  it("instant transfers carry the fee from the settings", async () => {
    const f = fakeDeps({ candidates: async () => [ready({ method: "instant" })] });
    await runPayoutJob(new Date("2027-01-01T09:30:00Z"), f.deps);
    expect(f.created).toEqual([{ referrerId: "r1", month: "2027-01-01", reasons: [], amount: 6000, fee: 250 }]);
  });
});

describe("sending one payout", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined));

  it("does nothing without a provider", async () => {
    expect(await sendOnePayout("p1", fakeDeps({ provider: null }).deps)).toBe(false);
  });

  it("a payout cancelled at the last check (rewards reversed) is not sent", async () => {
    const f = fakeDeps({ prepareSend: async () => ({ send: false, reason: "cancelled" }) });
    expect(await sendOnePayout("p1", f.deps)).toBe(true);
    expect(f.provider.send).not.toHaveBeenCalled();
  });

  it("a paused or removed partner's payout is not sent and waits", async () => {
    const f = fakeDeps({ prepareSend: async () => ({ send: false, reason: "not_active" }) });
    expect(await sendOnePayout("p1", f.deps)).toBe(false);
    expect(f.provider.send).not.toHaveBeenCalled();
  });

  it("a Stripe error leaves it approved for the next run (not marked sent)", async () => {
    const f = fakeDeps();
    (f.provider.send as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("down"), { code: "api_error" }));
    expect(await sendOnePayout("p_r1", f.deps)).toBe(false);
    expect(f.sent).toEqual([]);
  });
});

describe("the payouts webhook", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined));

  function hook(event: unknown, over: Partial<WebhookDeps> = {}) {
    const deps: WebhookDeps = {
      provider: { parseEvent: async (_raw, sig) => { if (sig !== "good") throw new Error("bad"); return event as never; } },
      claim: async () => "process",
      finish: vi.fn(async () => undefined),
      markResult: vi.fn(async () => ({ referrer_id: "r1", status: "failed", changed: true })),
      recipientStatus: vi.fn(async () => undefined),
      alert: vi.fn(),
      ...over,
    };
    return deps;
  }
  const failed = { kind: "payout", eventId: "evt_1", type: "v2.money_management.outbound_payment.failed", stripePayoutId: "obp_1", result: "failed", reason: "account_closed" };

  it("refuses a bad signature before reading anything", async () => {
    const deps = hook(failed);
    expect(await processPayoutWebhook("{}", "bad", deps)).toEqual({ status: 400, body: { ok: false, error: "bad_signature" } });
    expect(deps.markResult).not.toHaveBeenCalled();
  });

  it("a failed payout makes the rewards payable again and alerts the team", async () => {
    const deps = hook(failed);
    expect(await processPayoutWebhook("{}", "good", deps)).toEqual({ status: 200, body: { ok: true } });
    expect(deps.markResult).toHaveBeenCalledWith("obp_1", "failed", "account_closed");
    expect(deps.alert).toHaveBeenCalledWith({ type: "payoutFailed" });
    expect(deps.finish).toHaveBeenCalledWith("evt_1", null);
  });

  it("each event is handled once", async () => {
    const deps = hook(failed, { claim: async () => "duplicate" });
    expect((await processPayoutWebhook("{}", "good", deps)).status).toBe(200);
    expect(deps.markResult).not.toHaveBeenCalled();
    expect((await processPayoutWebhook("{}", "good", hook(failed, { claim: async () => "busy" }))).status).toBe(409);
  });

  it("a ready bank account is saved", async () => {
    const deps = hook({ kind: "recipient", eventId: "evt_2", type: "v2.core.account[configuration.recipient].capability_status_updated", recipientId: "acct_1", ready: true });
    await processPayoutWebhook("{}", "good", deps);
    expect(deps.recipientStatus).toHaveBeenCalledWith("acct_1", "ready");
  });

  it("a database error answers 500 so Stripe retries", async () => {
    const deps = hook(failed, { markResult: async () => { throw Object.assign(new Error("x"), { code: "40001" }); } });
    expect((await processPayoutWebhook("{}", "good", deps)).status).toBe(500);
    expect(deps.finish).toHaveBeenCalledWith("evt_1", "40001");
  });
});

describe("the Stripe Global Payouts adapter (Stripe faked)", () => {
  const env = { STRIPE_PAYOUTS_SECRET_KEY: "rk_test_x", STRIPE_FINANCIAL_ACCOUNT_ID: "fa_1", STRIPE_PAYOUTS_WEBHOOK_SECRET: "whsec_x" };
  beforeEach(() => {
    stripeCalls.length = 0;
  });

  it("is off until all three settings are there", () => {
    expect(isPayoutsConfigured({})).toBe(false);
    expect(isPayoutsConfigured({ ...env, STRIPE_FINANCIAL_ACCOUNT_ID: "" })).toBe(false);
    expect(isPayoutsConfigured(env)).toBe(true);
    expect(() => stripePayoutProvider({})).toThrow(PayoutsNotConfigured);
  });

  it("sends standard payouts by ACH and instant by RTP, from the financial account, once per payout", async () => {
    const p = stripePayoutProvider(env);
    expect(await p.send({ payoutId: "p1", recipientId: "acct_1", netCents: 5750, method: "instant" })).toBe("obp_1");
    await p.send({ payoutId: "p2", recipientId: "acct_1", netCents: 6000, method: "standard" });
    const [instant, standard] = stripeCalls.map((c) => c.args as [Record<string, any>, { idempotencyKey: string }]); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(instant[0]).toMatchObject({
      amount: { value: 5750, currency: "usd" }, from: { financial_account: "fa_1" },
      to: { recipient: "acct_1", payout_method_options: { bank_account: { preferred_networks: ["rtp"] } } },
    });
    expect(instant[1]).toEqual({ idempotencyKey: "payout/p1" });
    expect(standard[0].to.payout_method_options.bank_account.preferred_networks).toEqual(["ach"]);
  });

  it("makes a recipient once per referrer and a link to Stripe's bank form", async () => {
    const p = stripePayoutProvider(env);
    expect(await p.createRecipient({ referrerId: "r1", email: null, name: "Pat Media" })).toBe("acct_new");
    expect(stripeCalls[0].args[1]).toEqual({ idempotencyKey: "recipient/r1" });
    expect(await p.onboardingLink("acct_new", "https://app.test/partner?bank=done", "https://app.test/partner/bank")).toBe("https://connect.stripe.test/setup");
  });

  it("reads thin events: posted -> paid, failed -> failed with Stripe's reason, account -> ready", async () => {
    const p = stripePayoutProvider(env);
    const ev = (type: string, id: string) => JSON.stringify({ id: "evt_1", type, related_object: { id } });
    expect(await p.parseEvent(ev("v2.money_management.outbound_payment.posted", "obp_1"), "good"))
      .toEqual({ kind: "payout", eventId: "evt_1", type: "v2.money_management.outbound_payment.posted", stripePayoutId: "obp_1", result: "paid", reason: null });
    expect(await p.parseEvent(ev("v2.money_management.outbound_payment.failed", "obp_1"), "good"))
      .toMatchObject({ kind: "payout", result: "failed", reason: "account_closed" });
    expect(await p.parseEvent(ev("v2.core.account[configuration.recipient].capability_status_updated", "acct_1"), "good"))
      .toMatchObject({ kind: "recipient", recipientId: "acct_1", ready: true });
    expect(await p.parseEvent(ev("v2.core.event_destination.ping", "x"), "good")).toMatchObject({ kind: "ignored" });
    await expect(p.parseEvent("{}", "nope")).rejects.toThrow();
    await expect(p.parseEvent("{}", null)).rejects.toThrow();
  });
});
