// Care plans (src/lib/care-plans) and the bank permission box
// (src/lib/billing/bank-consent.ts): the exact words, that nothing starts
// without them, and the emails. The tables: tests/db/care-plans.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  load: vi.fn(), underLimit: vi.fn(), start: vi.fn(), change: vi.fn(), mirror: vi.fn(), retrieve: vi.fn(), pay: vi.fn(), claim: vi.fn(), email: vi.fn(),
  log: [] as { table: string; op: string; row?: Record<string, unknown> }[],
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "Test browser" }) }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => () => "Change plan" }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: (table: string) => {
  const q: Record<string, unknown> = { error: null, data: null };
  for (const op of ["insert", "update", "delete"]) q[op] = (row?: Record<string, unknown>) => { m.log.push({ table, op, row }); return q; };
  for (const op of ["eq", "is"]) q[op] = () => q;
  return q;
} }) }));
vi.mock("@/lib/capture/rate-limit", () => ({ underLimit: m.underLimit }));
vi.mock("@/lib/billing/deps", () => ({ errorCode: () => "test", billingDeps: () => ({
  stripe: { subscriptions: { retrieve: m.retrieve }, invoices: { pay: m.pay } }, store: { subscriptionByStripeId: async () => ({ id: "plan-row" }) },
  plans: { claimConfirmed: m.claim }, email: m.email, now: () => new Date(),
}) }));
vi.mock("@/lib/billing/invoices", () => ({ mirrorInvoice: m.mirror }));
vi.mock("@/lib/billing/subscriptions", () => ({ startCarePlan: m.start, changeCarePlan: m.change }));
vi.mock("@/lib/care-plans/view", () => ({ loadPlan: m.load }));

import { tickedAt } from "@/lib/billing/bank-consent";
import { agreeToPlan, type AgreeInput } from "@/lib/care-plans/actions";
import { cancelledEmail, freeEndsEmail, remindFreeMonths, startedEmail, type PlanAgreement, type PlanStore } from "@/lib/care-plans/life";
import { planWords, type PlanFacts } from "@/lib/care-plans/plan";

const FACTS: PlanFacts = { plan: "Checkup + Playbooks", description: "A monthly checkup.", cents: 50000, freeUntil: null, changeOn: null, spanish: false };
const ID = "54000000-0000-4000-8000-000000000001", AT = "2027-01-01T12:00:00.000Z";
const view = (over: Record<string, unknown> = {}, facts: Partial<PlanFacts> = {}) => ({
  who: { userId: "user-1", orgId: "org-1", orgName: "Diaz", email: "ana@example.test" }, offer: { id: "offer-1", key: "care_checkup", name: FACTS.plan },
  subscription: null, trialDays: 0, offered: null, methods: ["bank", "card"], facts: { ...FACTS, ...facts }, ...over,
});
const input = (method: "bank" | "card", facts: PlanFacts = FACTS): AgreeInput => {
  const w = planWords(facts, method, "Change plan");
  return { id: ID, method, name: "Ana Diaz", title: "Owner", company: "Diaz Plumbing LLC", entity: "Florida LLC", businessAddress: "1 Main St, Tampa", disclosure: w.disclosure, boxes: w.boxes.map((text) => ({ text, at: AT })) };
};
const wrote = (table: string, op: string) => m.log.filter((l) => l.table === table && l.op === op).map((l) => l.row);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.log.length = 0;
  m.load.mockResolvedValue(view());
  m.underLimit.mockResolvedValue(true);
  m.start.mockResolvedValue("sub_1");
  m.retrieve.mockResolvedValue({ id: "sub_1", status: "incomplete", latest_invoice: { id: "in_1", status: "open" } });
  m.mirror.mockResolvedValue("invoice-row");
  m.claim.mockResolvedValue(null);
});

describe("the words before a care plan starts", () => {
  it("says the price, the first charge and how to cancel, and which button to press", () => {
    expect(planWords(FACTS, "card", "Change plan")).toMatchObject({
      disclosure: "Checkup + Playbooks: $500.00 per month, charged today and then automatically every month to your card until you cancel. Cancel anytime in the portal or by email to corp@miodiollc.com. Your plan stays active until the end of the month you paid for.",
      button: "Subscribe and pay $500.00",
    });
    const free = planWords({ ...FACTS, freeUntil: "2027-02-02T03:00:00Z" }, "bank", "Change plan"); // still February 1 in New York
    expect(free.disclosure).toContain("free until February 1, 2027. On February 1, 2027, and automatically every month after that, we will charge $500.00 to your bank account");
    expect(free.button).toBe("Start free month");
    const change = planWords({ ...FACTS, changeOn: "2027-02-10T15:00:00Z" }, "card", "Change plan");
    expect(change.disclosure).toContain("charged on February 10, 2027 and then automatically every month");
    expect(change.button).toBe("Change plan");
  });
  it("adds a box for a bank account, and one in Spanish", () => {
    expect(planWords(FACTS, "card", "").boxes).toHaveLength(1);
    expect(planWords(FACTS, "bank", "").boxes[1]).toBe("I am authorized to use this bank account, and I authorize MioDio LLC, through Stripe, to debit $500.00 each month for my care plan until I cancel.");
    expect(planWords({ ...FACTS, spanish: true }, "bank", "").boxes).toHaveLength(3);
  });
  it("a tick counts only for exactly these words, and never for a later time", () => {
    const now = new Date("2027-01-02T13:00:00Z");
    expect(tickedAt({ text: "Yes", at: AT }, "Yes", now)).toBe(AT);
    expect(tickedAt({ text: "Yes", at: "2030-01-01T00:00:00Z" }, "Yes", now)).toBe(now.toISOString());
    for (const bad of [null, { text: "yes", at: AT }, { text: "Yes", at: "" }, "Yes"]) expect(tickedAt(bad, "Yes", now)).toBeNull();
  });
});

describe("agreeing", () => {
  it("saves what they agreed to first, then starts the plan, and sends them to the first payment", async () => {
    m.start.mockImplementation(async () => { expect(wrote("care_plan_agreements", "insert")).toHaveLength(1); return "sub_1"; });
    expect(await agreeToPlan("care_checkup", input("bank"))).toEqual({ status: "done", path: "/billing/invoices/invoice-row" });
    expect(m.start.mock.calls[0][1]).toEqual({ orgId: "org-1", offerId: "offer-1", trialDays: 0, payMethod: "ach" });
    const row = wrote("care_plan_agreements", "insert")[0]!;
    expect(row).toMatchObject({ id: ID, status: "agreed", method: "bank", price_cents: 50000, email: "ana@example.test", disclosure: input("bank").disclosure });
    expect(row.terms).toMatchObject({ device: "Test browser", boxes: input("bank").boxes });
    for (const part of ["# Proposal CP-54000000", "## Not included", "MioDio Nondisclosure Agreement", "MioDio Terms of Service"]) expect(row.agreement).toContain(part);
    expect(wrote("bank_authorizations", "insert")[0]).toMatchObject({ subject: "care_plan", subject_id: "plan-row", words: input("bank").boxes[1].text, ticked_at: AT });
  });

  it("starts nothing without every box, with other words, or for someone who may not", async () => {
    const good = input("bank");
    expect(await agreeToPlan("care_checkup", { ...good, boxes: good.boxes.slice(0, 1) })).toEqual({ status: "unticked" });
    expect(await agreeToPlan("care_checkup", { ...good, disclosure: good.disclosure.replace("$500", "$5") })).toEqual({ status: "changed" });
    expect(await agreeToPlan("care_checkup", { ...good, company: "" })).toEqual({ status: "invalid" });
    m.load.mockResolvedValue(view({ methods: ["card"] }));
    expect(await agreeToPlan("care_checkup", good)).toEqual({ status: "changed" });
    for (const no of ["notAllowed", "hasPlan", "notNow", "notFound"]) {
      m.load.mockResolvedValue(no);
      expect(await agreeToPlan("care_checkup", good)).toEqual({ status: no });
    }
    m.load.mockResolvedValue(view());
    m.underLimit.mockResolvedValue(false);
    expect(await agreeToPlan("care_checkup", good)).toEqual({ status: "tooMany" });
    expect(m.start).not.toHaveBeenCalled();
    expect(m.log).toEqual([]);
  });

  it("a free month starts at once, uses up the team's offer, and asks for a way to pay", async () => {
    const facts = { ...FACTS, freeUntil: "2027-02-01T17:00:00Z" };
    m.load.mockResolvedValue(view({ trialDays: 30, offered: { id: "offer-row", by: "staff-1" } }, facts));
    m.retrieve.mockResolvedValue({ id: "sub_1", status: "trialing" });
    expect(await agreeToPlan("care_checkup", input("card", facts))).toEqual({ status: "done", path: "/billing#methods" });
    expect(m.claim).toHaveBeenCalledWith("sub_1");
    expect(wrote("care_plan_agreements", "insert")[0]).toMatchObject({ trial_days: 30, offered_by: "staff-1" });
    expect(wrote("care_plan_agreements", "delete")).toHaveLength(1);
    expect(wrote("bank_authorizations", "insert")).toEqual([]);
  });

  it("changes the plan they have, and forgets the agreement when Stripe refuses", async () => {
    const facts = { ...FACTS, changeOn: "2027-02-10T15:00:00Z" };
    m.load.mockResolvedValue(view({ subscription: "sub_9", methods: ["card"] }, facts));
    m.retrieve.mockResolvedValue({ id: "sub_9", status: "active" });
    expect(await agreeToPlan("care_checkup", input("card", facts))).toEqual({ status: "done", path: "/billing#care-plan" });
    expect(m.change.mock.calls[0].slice(1)).toEqual(["org-1", "sub_9", "offer-1"]);
    expect(m.start).not.toHaveBeenCalled();
    m.log.length = 0;
    m.change.mockRejectedValueOnce(new Error("no"));
    expect(await agreeToPlan("care_checkup", input("card", facts))).toEqual({ status: "failed" });
    expect(wrote("care_plan_agreements", "delete")).toHaveLength(1);
  });
});

describe("the emails", () => {
  const a: PlanAgreement = { id: ID, org_id: "org-1", email: "ana@example.test", disclosure: "What they agreed to.", price_cents: 50000, stripe_subscription_id: "sub_1", terms: { plan: FACTS.plan, change: false } };
  it("say what was agreed, when the first charge is, and when a cancelled plan ends", () => {
    expect(startedEmail(a).text).toContain("Your Checkup + Playbooks care plan is active. What they agreed to.");
    const free = freeEndsEmail(a, "2027-02-10T15:00:00Z");
    expect(free.subject).toBe("Your free MioDio care plan month ends on February 10, 2027");
    expect(free.text).toContain("MioDio will charge $500.00 for your Checkup + Playbooks care plan, and then every month until you cancel. To avoid the charge, cancel before February 10, 2027");
    expect(cancelledEmail("ana@example.test", "sub_1", "2027-02-10T15:00:00Z").text).toContain("Your plan will end on February 10, 2027. You will not be charged again.");
  });
  it("the free month email looks 8 days ahead, and a failed one is tried again", async () => {
    const plans = { endingSoon: vi.fn(async () => [{ ...a, trial_end: "2027-01-09T15:00:00Z" }]), claimReminded: vi.fn(async () => true), unclaim: vi.fn(async () => {}) };
    const email = vi.fn(async () => ({}));
    const deps = { plans: plans as unknown as PlanStore, email, now: () => new Date("2027-01-02T00:00:00Z") };
    expect(await remindFreeMonths(deps)).toBe(1);
    expect(plans.endingSoon).toHaveBeenCalledWith("2027-01-10T00:00:00.000Z");
    email.mockRejectedValueOnce(new Error("down"));
    expect(await remindFreeMonths(deps)).toBe(0);
    expect(plans.unclaim).toHaveBeenCalledWith(ID, "reminded_at");
    plans.claimReminded.mockResolvedValue(false);
    expect(await remindFreeMonths(deps)).toBe(0);
  });
});
