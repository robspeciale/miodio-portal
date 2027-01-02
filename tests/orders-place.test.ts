// Placing an order (src/lib/orders/place.ts, src/lib/intake/order.ts), and the
// order in the chat itself. The database part: tests/db/orders.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { chatTurn, type ChatDeps, type SessionRow, type TranscriptEntry } from "@/lib/intake/chat";
import type { Shop } from "@/lib/intake/checkout";
import { orderFromChat, type ChatOrderDeps } from "@/lib/intake/order";
import type { OfferInfo } from "@/lib/intake/format";
import { parseOrder } from "@/lib/intake/validate";
import type { OrderDraft, OrderOffer } from "@/lib/orders/order";
import { BINDING_NOTE, NOT_INCLUDED_LIST, orderBoxes } from "@/lib/legal/words";
import { ORDER_DEFAULTS } from "@/lib/orders/settings";

const SESSION = "50000000-0000-4000-8000-000000000001", NOW = "2027-01-02T12:00:00.000Z";
const item = (key: string, name: string, group: OrderOffer["group"], dollars: number, max = 1): OrderOffer =>
  ({ key, name, description: null, group, max, unitCents: dollars * 100, monthly: false, spec: key.startsWith("fiber_e") ? null : { included: [`1 ${name}`], needs: [] } });
const LIST = {
  offers: [item("mcc_starter", "Command Center Starter", "command_center", 2500), item("fiber_form_replies", "AI Fiber: drafted replies", "ai_fibers", 2000), item("fiber_web_leads", "AI Fiber: website leads", "ai_fibers", 750),
    item("fiber_extra_app", "Extra app", "ai_fibers", 375, 20)],
  bots: [{ name: "Lead Responder", description: "Drafts a first reply" }, { name: "Inbox Sorter", description: "Sorts new email" }],
  settings: ORDER_DEFAULTS,
};
const DRAFT: OrderDraft = { lines: [{ offer: "fiber_form_replies", quantity: 1 }, { offer: "fiber_web_leads", quantity: 1 }], unlisted: [], checks: [], bots: [] };
const row = (order: OrderDraft | null = DRAFT, extra: Partial<SessionRow> = {}): SessionRow => ({
  id: SESSION, user_id: "user-1", org_id: null, chat_mode: "ai", ai_conversation_id: null, has_budget: false, review_starts_at: null, contact_left: false,
  transcript: order ? [{ role: "user", text: "Hi", at: NOW }, { role: "assistant", text: "Here.", at: NOW, order }] : [], ...extra,
});
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("buying the order in the chat", () => {
  const BODY = { intakeSessionId: SESSION, totalCents: 275000, name: "Ana Ruiz", email: "ana@example.test", title: "Owner",
    company: "Ruiz LLC", entity: "Florida LLC", address: "1 Main St", bots: null as string[] | null, turnstileToken: "t", userId: "user-1", ip: "1.2.3.4", userAgent: "test" };
  const run = async (change: Partial<Record<keyof typeof BODY, string | number | string[] | null>> = {}, { session = row(), deps = {} as Partial<ChatOrderDeps> } = {}) => {
    const save = vi.fn(async (o: Record<string, unknown>) => ({ status: o.kind as "placed", orderId: "o1", orgId: "org", fresh: true,
      agreement: o.kind === "placed" ? { quoteId: "q", proposalNumber: 1001, title: String(o.title), totalCents: 275000, validUntil: null, url: "https://app.test/o/abc" } : null }));
    const [alertTeam, emailLink, saveTurn] = [vi.fn(), vi.fn(async () => {}), vi.fn(async () => {})];
    const result = await orderFromChat({ ...BODY, ...change } as typeof BODY, {
      priceList: async () => LIST, owned: async () => [], save, emailLink, alertTeam, loadSession: async () => session, saveTurn, scheduleBrief: vi.fn(), hadCall: async () => false, ...deps,
    });
    return { result, save, alertTeam, emailLink, saveTurn };
  };

  it("saves our own prices and wording as the proof, tells the team, and opens the agreement", async () => {
    const { result, save, alertTeam, emailLink, saveTurn } = await run();
    expect(result).toMatchObject({ status: "sign", url: "https://app.test/o/abc" });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ channel: "website", kind: "placed", total_cents: 275000, ip: "1.2.3.4", org: null }),
      expect.objectContaining({ company: "Ruiz LLC" }), expect.objectContaining({ timeline: expect.stringContaining("not a guaranteed date"),
        confirmations: orderBoxes(true), notIncluded: NOT_INCLUDED_LIST.join("\n"), signNote: BINDING_NOTE }));
    expect(alertTeam).toHaveBeenCalledWith("o1", "org", "placed");
    expect(emailLink).toHaveBeenCalledOnce();
    expect(saveTurn).toHaveBeenCalledOnce();
  });

  it("who had a free call, or has one coming, doesn't confirm skipping it", async () => {
    const boxes = expect.objectContaining({ confirmations: orderBoxes(false) });
    expect((await run({}, { deps: { hadCall: async () => true } })).save).toHaveBeenCalledWith(expect.anything(), expect.anything(), boxes);
    expect((await run({}, { session: row(DRAFT, { review_starts_at: NOW }) })).save).toHaveBeenCalledWith(expect.anything(), expect.anything(), boxes);
  });

  it("a Command Center needs its bots by name, from the form or the chat", async () => {
    const session = row({ ...DRAFT, lines: [{ offer: "mcc_starter", quantity: 1 }] });
    const none = await run({ totalCents: 250000 }, { session });
    expect(none.result).toMatchObject({ status: "details" });
    expect(none.save).not.toHaveBeenCalled();
    const { result, save } = await run({ totalCents: 250000, bots: ["Inbox Sorter"] }, { session });
    expect(result).toMatchObject({ status: "sign" });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ bots: [{ name: "Inbox Sorter", description: "Sorts new email" }] }), expect.anything(),
      expect.objectContaining({ deliverables: expect.stringContaining("Inbox Sorter: Sorts new email") }));
  });

  it("another total than they saw: nothing is placed and the order is shown again", async () => {
    const { result, save } = await run({ totalCents: 1 });
    expect(result).toMatchObject({ status: "changed", order: { totalCents: 275000 } });
    expect(save).not.toHaveBeenCalled();
  });

  it("missing company details are asked for; someone else's chat or a chat without an order is not found", async () => {
    expect((await run({ entity: null })).result).toMatchObject({ status: "details" });
    expect((await run({ userId: "user-2" })).result).toEqual({ notFound: true });
    expect((await run({}, { session: row(null) })).result).toEqual({ notFound: true });
  });

  it("an order the team prices first needs no company, and never opens an agreement", async () => {
    const session = row({ ...DRAFT, checks: ["protected_data"] });
    const { result, save, alertTeam } = await run({ title: null, company: null, entity: null, address: null }, { session });
    expect(result).toMatchObject({ status: "needs_price", reply: expect.stringContaining("You don't pay anything") });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ kind: "needs_price", reasons: ["protected_data"] }), expect.anything(), null);
    expect(alertTeam).toHaveBeenCalledWith("o1", "org", "needs_price");
  });

  it("not set up, or the database fails: nothing charged, and the visitor is told", async () => {
    expect((await run({}, { deps: { priceList: async () => null } })).result).toMatchObject({ status: "unavailable" });
    expect((await run({}, { deps: { save: async () => { throw new Error("no"); } } })).result).toMatchObject({ status: "unavailable" });
  });

  it("the request is read strictly", () => {
    const { userId: _u, ip: _i, userAgent: _a, ...body } = BODY;
    void [_u, _i, _a];
    expect(parseOrder(body)).toMatchObject({ totalCents: 275000 });
    expect(parseOrder({ intakeSessionId: SESSION, totalCents: 0, name: "A", email: "a@example.test", turnstileToken: "t" })).toMatchObject({ company: null });
    for (const bad of [{ lines: [] }, { totalCents: -1 }, { totalCents: "275000" }, { company: "" }, { bots: "all" }, { bots: [5] }]) expect(parseOrder({ ...body, ...bad })).toBeNull();
  });
});

describe("the order in a chat reply", () => {
  const OFFERS: OfferInfo[] = [
    { key: "mcc_starter", name: "Command Center Starter", description: null, pricing: "listed", priceCents: 250000, allowedCents: [250000] },
    { key: "ai_fibers", name: "AI Fibers", description: null, pricing: "quoted", priceCents: null, allowedCents: [] },
  ];
  const SHOP: Shop = { canBuy: true, buyable: [{ key: "mcc_starter", depositPercent: 50 }], minutes: { remote: 90, onsite: 180 }, times: { remote: [], onsite: [] }, list: LIST };
  const turn = async (answers: { text: string; data: object }[], { shop = SHOP as Shop | null, session = row(null), customer = undefined as ChatDeps["customer"] } = {}) => {
    const asked: { instructions: string; messages: string }[] = [];
    let saved: TranscriptEntry[] = [];
    const result = await chatTurn({ intakeSessionId: SESSION, message: "Yes please", answers: null, budget: null, recommendations: null, referralCode: null, trafficSource: null, turnstileToken: "t", userId: "user-1" }, {
      store: { loadSession: async () => session, startSession: async () => SESSION, saveConsent: async () => {}, saveTurn: async (_s, _u, c) => { saved = c.entries; }, savePlan: async () => "p", planId: async () => null,
        loadOffers: async () => OFFERS, loadPrompt: async () => ({ version: 1, body: "RULES" }), audit: async () => {} },
      runAi: async (input) => {
        asked.push({ instructions: String(input.instructions), messages: input.messages.map((m) => String(m.content)).join("\n") });
        const a = answers[Math.min(asked.length, answers.length) - 1];
        return { text: `${a.text}\n\`\`\`json\n${JSON.stringify(a.data)}\n\`\`\`` } as never;
      },
      scheduleBrief: vi.fn(), openTimes: async () => [NOW], shop: async () => shop, customer,
    });
    return { result, asked, saved };
  };
  const PLAN = { items: [{ offer: "ai_fibers", does: ["Drafts a reply to each web form"] }], verify: [] };

  it("is added up by us, may be said out loud, and is saved with the reply", async () => {
    const { result, asked, saved } = await turn([{ text: "That comes to $2,750 in all.", data: { plan: PLAN, order: DRAFT } }]);
    expect(asked).toHaveLength(1);
    expect(asked[0].instructions).toContain("fiber_form_replies: AI Fiber: drafted replies, $2,000 each");
    expect(asked[0].messages).toContain("free Clarity Call first");
    expect(result).toMatchObject({ reply: "That comes to $2,750 in all.", checkout: { order: { totalCents: 275000, depositCents: 137500, needsPrice: [] } } });
    expect(saved[1].order).toEqual(DRAFT);
  });

  it("a sum that is wrong is asked for again", async () => {
    const { asked, result } = await turn([{ text: "That comes to $2,700.", data: { plan: PLAN, order: DRAFT } }, { text: "Here it is.", data: { plan: PLAN, order: DRAFT } }]);
    expect(asked).toHaveLength(2);
    expect(result).toMatchObject({ reply: "Here it is." });
  });

  it("a Command Center plan without an order still gets one", async () => {
    const { saved } = await turn([{ text: "Here is your plan.", data: { plan: { items: [{ offer: "mcc_starter", does: ["Drafts quotes"] }], verify: [] } } }]);
    expect(saved[1].order).toEqual({ lines: [{ offer: "mcc_starter", quantity: 1 }], unlisted: [], checks: [], bots: [] });
  });

  it("without ordering, the AI hears no price list and no order is shown", async () => {
    const { asked, result } = await turn([{ text: "Here is your plan.", data: { plan: PLAN, order: DRAFT } }], { shop: null });
    expect(asked[0].instructions).not.toContain("PRICE LIST");
    expect(result).not.toHaveProperty("checkout");
  });

  it("in the portal, the AI knows the customer, doesn't push the free call, and sticks to their company", async () => {
    const customer = { orgId: "org-1", about: "They are Ana at Diaz Plumbing." };
    // With a call booked they can still order.
    const mine = row(null, { org_id: "org-1", review_starts_at: NOW });
    const { asked, saved } = await turn([{ text: "Here it is.", data: { order: DRAFT } }], { customer, session: mine });
    expect(asked[0].messages).toContain("They are Ana at Diaz Plumbing.");
    expect(asked[0].messages).not.toContain("free Clarity Call first");
    expect(saved[1].order).toEqual(DRAFT);
    const other = await turn([{ text: "x", data: {} }], { customer, session: row(null, { org_id: "org-2" }) });
    expect(other.result).toEqual({ notFound: true });
    expect(other.asked).toHaveLength(0);
  });
});
