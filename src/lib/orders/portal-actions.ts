"use server";
// What the "Order something new" page does (/new-work): chat, order, talk to
// a person, start a care plan. Every action checks who is asking first
// (requester(): an Owner or Member, for their own company, never while viewing
// as), and everything from the browser is checked again. Prices, the limit and
// the rules come from the database, never from the page.
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { alertAfter } from "@/lib/alerts/dispatch";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isBillingConfigured } from "@/lib/billing/config";
import { billingDeps } from "@/lib/billing/deps";
import { startCarePlan } from "@/lib/billing/subscriptions";
import { underLimit, type Bucket } from "@/lib/capture/rate-limit";
import { bookPlanReview } from "@/lib/intake/book";
import { chatTurn } from "@/lib/intake/chat";
import { ALREADY, hasComingCall } from "@/lib/intake/no-chat";
import { realBookDeps, reviewTimes, supabaseIntakeStore } from "@/lib/intake/store";
import { readLine, readStart, readTimeZone } from "@/lib/intake/validate";
import { requester } from "@/lib/new-work/requester";
import { getMyName } from "@/lib/profile/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { sessionLines, startOrder } from "@/lib/session-orders/store";
import { isUuid } from "@/lib/team/queries";
import { readOrder, type OrderDraft } from "./order";
import { placeOrder } from "./place";
import { customerChatDeps, freeDays, runningPlan, startCustomerChat } from "./portal";
import { chatSummary, lastOrder } from "./portal-words";
import { loadOwned, loadPriceList, realPlaceDeps } from "./store";

export type Refusal = { status: "notAllowed" | "tooMany" | "invalid" | "failed" };
const failed = (what: string, error: unknown): Refusal => {
  console.error(`portal order page: ${what} failed`, (error as { code?: string })?.code ?? "unknown");
  return { status: "failed" };
};

// Who is asking, and whether they are within the limit. The chat is theirs,
// and about the company they are ordering for now.
async function enter(bucket: Bucket, sessionId: string | null) {
  const who = await requester();
  if (!who) return { refused: { status: "notAllowed" } as Refusal };
  if (sessionId !== null && !isUuid(sessionId)) return { refused: { status: "invalid" } as Refusal };
  const db = createAdminClient();
  if (!(await underLimit(db, bucket, who.userId))) return { refused: { status: "tooMany" } as Refusal };
  const session = sessionId ? await supabaseIntakeStore(db).loadSession(sessionId) : null;
  if (sessionId && (!session || session.user_id !== who.userId || session.org_id !== who.orgId)) return { refused: { status: "invalid" } as Refusal };
  return { who, db, session };
}

// One message in the order chat.
export type ChatAnswer = { status: "ok"; sessionId: string; reply: string; order: OrderDraft | null } | { status: "paused"; sessionId: string } | Refusal;
export async function sendOrderChat(sessionId: string | null, message: string): Promise<ChatAnswer> {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text || text.length > 2000) return { status: "invalid" };
  try {
    const on = await enter("portal_chat", sessionId);
    if (on.refused) return on.refused;
    const result = await chatTurn({
      intakeSessionId: sessionId, message: text, userId: on.who.userId,
      answers: null, budget: null, recommendations: null, referralCode: null, trafficSource: null, turnstileToken: "",
    }, await customerChatDeps(on.db, on.who, sessionId));
    if ("notFound" in result) return { status: "invalid" };
    if (result.mode === "scripted") return { status: "paused", sessionId: result.intakeSessionId };
    // The order as this turn left it, read back from what was saved.
    const saved = await supabaseIntakeStore(on.db).loadSession(result.intakeSessionId);
    return { status: "ok", sessionId: result.intakeSessionId, reply: result.reply, order: saved && lastOrder(saved.transcript) };
  } catch (error) {
    return failed("chat", error);
  }
}

// Sends the order: to sign and pay, or to the team for a price.
// sessionId: the chat it came from. What the AI noticed there (protected data,
// a rush...) always counts, whatever the page sends.
export type OrderInput = {
  sessionId: string | null; lines: OrderDraft["lines"]; unlisted: string[]; bots: string[]; totalCents: number;
  name: string; title: string; company: string; entity: string; address: string;
};
export type OrderAnswer = { status: "sign"; url: string } | { status: "needs_price" | "changed" | "details" | "unavailable" } | Refusal;
export async function placePortalOrder(input: OrderInput): Promise<OrderAnswer> {
  try {
    const on = await enter("portal_order", input?.sessionId ?? null);
    if (on.refused) return on.refused;
    if (!on.who.email) return { status: "notAllowed" };
    const list = await loadPriceList(on.db);
    if (!list) return { status: "unavailable" };
    const fromChat = on.session ? lastOrder(on.session.transcript) : null;
    const draft = readOrder({ lines: input.lines, unlisted: input.unlisted, checks: fromChat?.checks, bots: input.bots }, list.offers);
    const name = readLine(input.name, 1, 100);
    if (!draft || !name || !Number.isSafeInteger(input.totalCents)) return { status: "invalid" };
    // Left empty: fine for an order the team prices first (placeOrder says "details" otherwise).
    const optional = (v: unknown, min: number, max: number) => readLine(v, min, max) ?? undefined;
    const h = await headers();
    const result = await placeOrder({
      channel: "portal", sessionId: on.session?.id ?? null, orgId: on.who.orgId, userId: on.who.userId, draft,
      skippedCall: false, // the box about skipping the free call is for new customers on the website
      seen: { totalCents: input.totalCents },
      buyer: {
        name, email: on.who.email, title: optional(input.title, 1, 100), company: optional(input.company, 1, 200),
        entity: optional(input.entity, 2, 100), address: optional(input.address, 5, 300),
      },
      ip: clientIpFrom(h), userAgent: h.get("user-agent"),
    }, realPlaceDeps(on.db));
    if (result.status === "sign") return { status: "sign", url: result.url };
    if (result.status === "changed") refresh(); // shows today's prices
    return { status: result.status };
  } catch (error) {
    return failed("order", error);
  }
}

// "Talk to a person": the open times for a free call...
export async function personTimes(): Promise<string[] | null> {
  return (await requester()) ? reviewTimes() : null;
}

// ...booking one of them (the team gets the chat and a brief with it)...
export type CallAnswer = { status: "booked" | "notBooked"; reply: string; times: string[] } | Refusal;
export async function bookPerson(sessionId: string | null, start: string, timeZone: string): Promise<CallAnswer> {
  const [time, zone] = [readStart(start), readTimeZone(timeZone)];
  if (!time || !zone) return { status: "invalid" };
  try {
    const on = await enter("portal_order", sessionId);
    if (on.refused) return on.refused;
    const email = on.who.email;
    if (!email) return { status: "notAllowed" };
    if (await hasComingCall(on.db, email)) return { status: "booked", reply: ALREADY, times: [] };
    const result = await bookPlanReview({
      intakeSessionId: on.session?.id ?? (await startCustomerChat(on.db, on.who)), userId: on.who.userId,
      start: time, timeZone: zone, name: (await getMyName()) ?? on.who.orgName, email,
    }, realBookDeps(on.db));
    if ("notFound" in result) return { status: "invalid" };
    return result.status === "booked" ? { status: "booked", reply: result.reply, times: [] }
      : { status: "notBooked", reply: result.reply, times: result.bookingTimes };
  } catch (error) {
    return failed("call", error);
  }
}

// ...or a message, which opens a conversation under Messages without the AI.
export type MessageAnswer = { status: "sent"; threadId: string } | Refusal;
export async function messagePerson(sessionId: string | null, subject: string, message: string): Promise<MessageAnswer> {
  const body = typeof message === "string" ? message.trim() : "";
  if (!body || body.length > 5000) return { status: "invalid" };
  try {
    const on = await enter("portal_order", sessionId);
    if (on.refused) return on.refused;
    const list = await loadPriceList(on.db);
    const summary = on.session ? chatSummary(on.session.transcript, list?.offers ?? []) : "";
    // With their own sign-in, so the database checks that they may write.
    const { supabase } = await getAuth();
    const { data, error } = await supabase.rpc("ask_person", {
      p_org: on.who.orgId, p_subject: readLine(subject, 1, 120) ?? "A new order", p_body: [body, summary].filter(Boolean).join("\n\n"),
    });
    if (error) return failed("message", error);
    alertAfter({ type: "message", orgId: on.who.orgId, threadId: data as string, fromTeam: false, actorId: on.who.userId });
    return { status: "sent", threadId: data as string };
  } catch (error) {
    return failed("message", error);
  }
}

// A Strategy Session: its own page, where they pay and pick a time.
export async function startPortalSession(sessionId: string | null): Promise<{ status: "ok"; path: string } | Refusal> {
  try {
    const on = await enter("portal_order", sessionId);
    if (on.refused) return on.refused;
    if (!on.who.email || !(await sessionLines(on.db))) return { status: "notAllowed" };
    const chat = on.session?.id ?? (await startCustomerChat(on.db, on.who));
    const order = await startOrder(on.db, { sessionId: chat, userId: on.who.userId, channel: "portal" }, {
      org_id: on.who.orgId, email: on.who.email.toLowerCase(), name: (await getMyName()) ?? on.who.orgName.slice(0, 100),
    });
    return { status: "ok", path: `/strategy-session/${order.code}` };
  } catch (error) {
    return failed("strategy session", error);
  }
}

// Starts a care plan. They add a way to pay in Billing, which starts it.
export type PlanAnswer = { status: "started" | "hasPlan" } | Refusal;
export async function startPortalPlan(offerKey: string, payMethod: "ach" | "card"): Promise<PlanAnswer> {
  try {
    const on = await enter("portal_order", null);
    if (on.refused) return on.refused;
    if (!isBillingConfigured() || !(await can("billing.manage_plan", on.who.orgId))) return { status: "notAllowed" };
    if (await runningPlan(on.who.orgId)) return { status: "hasPlan" };
    const { data: offer } = await on.db.from("offers").select("id, key").eq("key", String(offerKey)).eq("offer_type", "care_plan").eq("active", true).maybeSingle();
    if (!offer) return { status: "invalid" };
    const trialDays = await freeDays(on.db, on.who.orgId, offer.key, await loadOwned(on.db, on.who.orgId));
    await startCarePlan(billingDeps(), { orgId: on.who.orgId, offerId: offer.id, trialDays, payMethod: payMethod === "card" ? "card" : "ach" });
    return { status: "started" };
  } catch (error) {
    return failed("care plan", error);
  }
}
