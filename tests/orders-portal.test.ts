// "Order something new" in the portal (src/lib/orders/portal-words.ts and
// portal-actions.ts): what the AI knows about the customer, what the team gets
// when they ask for a person, and that every action checks who asks first. The
// database part: tests/db/portal-orders.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requester: vi.fn(), underLimit: vi.fn(), loadSession: vi.fn(), placeOrder: vi.fn(), rpc: vi.fn(), alertAfter: vi.fn(),
  bookPlanReview: vi.fn(), hasComingCall: vi.fn(), startCustomerChat: vi.fn(), startCarePlan: vi.fn(), runningPlan: vi.fn(),
  can: vi.fn(), refresh: vi.fn(), chatTurn: vi.fn(), list: { value: null as unknown },
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ refresh: m.refresh }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "Test browser" }) }));
vi.mock("@/lib/new-work/requester", () => ({ requester: m.requester }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { id: "offer-1", key: "care_checkup" } }) }; return q; },
}) }));
vi.mock("@/lib/capture/rate-limit", () => ({ underLimit: m.underLimit }));
vi.mock("@/lib/auth/session", () => ({ getAuth: async () => ({ supabase: { rpc: m.rpc } }) }));
vi.mock("@/lib/auth/permissions", () => ({ can: m.can }));
vi.mock("@/lib/alerts/dispatch", () => ({ alertAfter: m.alertAfter }));
vi.mock("@/lib/billing/config", () => ({ isBillingConfigured: () => true }));
vi.mock("@/lib/billing/deps", () => ({ billingDeps: () => ({}) }));
vi.mock("@/lib/billing/subscriptions", () => ({ startCarePlan: m.startCarePlan }));
vi.mock("@/lib/intake/book", () => ({ bookPlanReview: m.bookPlanReview }));
vi.mock("@/lib/intake/no-chat", () => ({ ALREADY: "Already booked.", hasComingCall: m.hasComingCall }));
vi.mock("@/lib/intake/store", () => ({ realBookDeps: () => ({}), reviewTimes: async () => ["2027-01-05T15:00:00.000Z"], supabaseIntakeStore: () => ({ loadSession: m.loadSession }) }));
vi.mock("@/lib/profile/queries", () => ({ getMyName: async () => "Ana Diaz" }));
vi.mock("@/lib/orders/store", () => ({ loadOwned: async () => ["mcc_starter"], loadPriceList: async () => m.list.value, realPlaceDeps: () => ({}) }));
vi.mock("@/lib/orders/place", () => ({ placeOrder: m.placeOrder }));
vi.mock("@/lib/orders/portal", () => ({ customerChatDeps: async () => ({}), freeDays: async () => 30, runningPlan: m.runningPlan, startCustomerChat: m.startCustomerChat }));
vi.mock("@/lib/intake/chat", async (real) => ({ ...(await real<object>()), chatTurn: m.chatTurn }));

import type { TranscriptEntry } from "@/lib/intake/chat";
import type { OrderDraft } from "@/lib/orders/order";
import { bookPerson, messagePerson, placePortalOrder, sendOrderChat, startPortalPlan, type OrderInput } from "@/lib/orders/portal-actions";
import { aboutCustomer, chatSummary } from "@/lib/orders/portal-words";
import { ORDER_DEFAULTS } from "@/lib/orders/settings";

const SESSION = "51000000-0000-4000-8000-000000000001", at = "2027-01-02T12:00:00.000Z";
const OFFERS = [{ key: "fiber_simple", name: "AI Fiber, Simple", description: null, group: "ai_fibers" as const, max: 10, unitCents: 100000, monthly: false, spec: { included: ["1 automation"], needs: [] } }];
const ORDER: OrderDraft = { lines: [{ offer: "fiber_simple", quantity: 2 }], unlisted: ["A phone robot"], checks: ["protected_data"], bots: [] };
const CHAT: TranscriptEntry[] = [
  { role: "user", text: "I want\n leads answered", at }, { role: "assistant", text: "Here.", at, order: ORDER }, { role: "user", text: "And by phone too", at },
];
const WHO = { userId: "user-1", orgId: "org-1", orgName: "Diaz Plumbing", email: "ana@example.test" };
const INPUT: OrderInput = { sessionId: null, lines: [{ offer: "fiber_simple", quantity: 1 }], unlisted: [], bots: [], totalCents: 100000,
  name: "Ana Diaz", title: "Owner", company: "Diaz Plumbing LLC", entity: "Florida LLC", address: "1 Main St, Tampa" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.requester.mockResolvedValue(WHO);
  m.underLimit.mockResolvedValue(true);
  m.loadSession.mockResolvedValue({ id: SESSION, user_id: "user-1", org_id: "org-1", transcript: CHAT });
  m.placeOrder.mockResolvedValue({ status: "sign", url: "/o/code" });
  m.rpc.mockResolvedValue({ data: "thread-1", error: null });
  m.hasComingCall.mockResolvedValue(false);
  m.runningPlan.mockResolvedValue(null);
  m.can.mockResolvedValue(true);
  m.list.value = { offers: OFFERS, bots: [], settings: ORDER_DEFAULTS };
});

describe("the words around the chat", () => {
  it("tells the AI who it talks to, what they have, and their earlier chats", () => {
    const about = aboutCustomer({ name: "Ana Diaz", company: "Diaz Plumbing", bought: ["Command Center Starter"], carePlan: null,
      projects: [{ name: "Bots", status: "in_progress" }], earlier: [CHAT, []] }, OFFERS);
    expect(about).toContain("Ana Diaz at Diaz Plumbing");
    expect(about).toContain("Already bought from us: Command Center Starter.");
    expect(about).toContain("no care plan");
    expect(about).toContain("Bots (in progress)");
    expect(about).toContain("looked at: 2 x AI Fiber, Simple; A phone robot (not on the price list)");
  });

  it("gives the team the gist, and nothing when they said nothing", () => {
    expect(chatSummary(CHAT, OFFERS)).toBe([
      "From my chat with the AI assistant:", "- Order so far: 2 x AI Fiber, Simple; A phone robot (not on the price list)",
      "- I first asked: I want leads answered", "- I last said: And by phone too"].join("\n"));
    expect(chatSummary([], OFFERS)).toBe("");
  });
});

describe("who may do it", () => {
  const all = { chat: () => sendOrderChat(null, "Hi"), order: () => placePortalOrder(INPUT), call: () => bookPerson(null, "2027-01-05T15:00:00.000Z", "America/New_York"),
    message: () => messagePerson(null, "Order", "Hi"), plan: () => startPortalPlan("care_checkup", "ach") };
  it.each(Object.entries(all))("%s: not without a customer account, and not too often", async (_name, run) => {
    m.requester.mockResolvedValue(null);
    expect(await run()).toEqual({ status: "notAllowed" });
    m.requester.mockResolvedValue(WHO);
    m.underLimit.mockResolvedValue(false);
    expect(await run()).toEqual({ status: "tooMany" });
    for (const fn of [m.chatTurn, m.placeOrder, m.bookPlanReview, m.rpc, m.startCarePlan]) expect(fn).not.toHaveBeenCalled();
  });

  it("another person's chat, or one of another company, is refused", async () => {
    for (const other of [{ user_id: "user-2", org_id: "org-1" }, { user_id: "user-1", org_id: "org-2" }]) {
      m.loadSession.mockResolvedValue({ id: SESSION, transcript: CHAT, ...other });
      expect(await placePortalOrder({ ...INPUT, sessionId: SESSION })).toEqual({ status: "invalid" });
      expect(await messagePerson(SESSION, "Order", "Hi")).toEqual({ status: "invalid" });
    }
    expect(m.placeOrder).not.toHaveBeenCalled();
  });
});

describe("ordering", () => {
  it("goes in for their company with the address of their account", async () => {
    expect(await placePortalOrder(INPUT)).toEqual({ status: "sign", url: "/o/code" });
    expect(m.placeOrder.mock.calls[0][0]).toMatchObject({ channel: "portal", sessionId: null, orgId: "org-1", userId: "user-1", seen: { totalCents: 100000 },
      draft: { lines: [{ offer: "fiber_simple", quantity: 1 }], checks: [] }, buyer: { email: "ana@example.test", company: "Diaz Plumbing LLC" }, userAgent: "Test browser" });
  });

  it("what the AI noticed in the chat counts, whatever the page sends", async () => {
    await placePortalOrder({ ...INPUT, sessionId: SESSION });
    expect(m.placeOrder.mock.calls[0][0].draft.checks).toEqual(["protected_data"]);
  });

  it("needs a name and something to order; a changed price shows today's", async () => {
    expect(await placePortalOrder({ ...INPUT, name: " " })).toEqual({ status: "invalid" });
    expect(await placePortalOrder({ ...INPUT, lines: [] })).toEqual({ status: "invalid" });
    m.placeOrder.mockResolvedValue({ status: "changed" });
    expect(await placePortalOrder(INPUT)).toEqual({ status: "changed" });
    expect(m.refresh).toHaveBeenCalledOnce();
  });
});

describe("the chat", () => {
  it("answers with the order as it was saved", async () => {
    m.chatTurn.mockResolvedValue({ intakeSessionId: SESSION, mode: "ai", reply: "Here you go." });
    expect(await sendOrderChat(null, "  Hi ")).toEqual({ status: "ok", sessionId: SESSION, reply: "Here you go.", order: ORDER });
    expect(m.chatTurn.mock.calls[0][0]).toMatchObject({ message: "Hi", userId: "user-1" });
  });
  it("says so when the AI rests, and never shows a raw error", async () => {
    m.chatTurn.mockResolvedValue({ intakeSessionId: SESSION, mode: "scripted", reply: "x" });
    expect(await sendOrderChat(null, "Hi")).toEqual({ status: "paused", sessionId: SESSION });
    m.chatTurn.mockRejectedValue(new Error("secret"));
    expect(await sendOrderChat(null, "Hi")).toEqual({ status: "failed" });
  });
});

describe("talking to a person", () => {
  it("a message opens a conversation with the gist of the chat, and tells the team", async () => {
    expect(await messagePerson(SESSION, "A new order", "Can you call me?")).toEqual({ status: "sent", threadId: "thread-1" });
    const [name, args] = m.rpc.mock.calls[0];
    expect(name).toBe("ask_person");
    expect(args).toMatchObject({ p_org: "org-1", p_subject: "A new order" });
    expect(args.p_body).toMatch(/^Can you call me\?\n\nFrom my chat/);
    expect(m.alertAfter).toHaveBeenCalledWith({ type: "message", orgId: "org-1", threadId: "thread-1", fromTeam: false, actorId: "user-1" });
  });

  it("a call works without a chat, and only one at a time", async () => {
    m.startCustomerChat.mockResolvedValue("new-chat");
    m.bookPlanReview.mockResolvedValue({ status: "booked", reply: "Booked." });
    expect(await bookPerson(null, "2027-01-05T15:00:00.000Z", "America/New_York")).toEqual({ status: "booked", reply: "Booked.", times: [] });
    expect(m.bookPlanReview.mock.calls[0][0]).toMatchObject({ intakeSessionId: "new-chat", name: "Ana Diaz", email: "ana@example.test" });
    m.hasComingCall.mockResolvedValue(true);
    expect(await bookPerson(null, "2027-01-05T15:00:00.000Z", "America/New_York")).toMatchObject({ reply: "Already booked." });
    expect(m.bookPlanReview).toHaveBeenCalledOnce();
  });
});

describe("a care plan", () => {
  it("starts with the free month they have coming, once, by someone who may", async () => {
    expect(await startPortalPlan("care_checkup", "card")).toEqual({ status: "started" });
    expect(m.startCarePlan.mock.calls[0][1]).toEqual({ orgId: "org-1", offerId: "offer-1", trialDays: 30, payMethod: "card" });
    m.runningPlan.mockResolvedValue({ status: "active" });
    expect(await startPortalPlan("care_checkup", "card")).toEqual({ status: "hasPlan" });
    m.can.mockResolvedValue(false);
    expect(await startPortalPlan("care_checkup", "card")).toEqual({ status: "notAllowed" });
  });
});
