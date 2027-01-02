// One turn of the AI Intake Chat (Build spec flow 1 steps 2-4, flow 11 step 4).
//
// The site's chat posts each visitor message to POST /api/intake/chat; the
// route checks the request (Turnstile, CORS, rate limit, the visitor's
// anonymous sign-in) and then calls chatTurn() here, which:
//   1. finds the visitor's own chat (or starts one);
//   2. in scripted mode (the AI paused earlier in this chat) just saves the
//      answer and says "scripted" again;
//   3. once the chat is very long, answers with a fixed closing line and no
//      AI call (src/lib/intake/pace.ts);
//      otherwise asks the AI through runAiJob (job "intake_chat"), with the
//      fixed instructions first (fit rules, catalog, answer format) and the
//      transcript after, so providers can cache the instructions;
//   4. reads the reply and its JSON block (src/lib/intake/format.ts) and runs
//      the price guard: a failed answer is asked for once more, then
//      replaced by CHAT_PRICE_FALLBACK, and the event is audited;
//   5. saves the turn (transcript, budget, conversation id) and the
//      recommendations on the Live plan;
//   6. when the chat already belongs to a lead, rewrites the brief after the
//      response (the lead added answers).
// When runAiJob answers "paused" (monthly cap, the $2 per-chat limit, or the
// AI unavailable) the result is { mode: "scripted" } and the site runs its
// scripted chat. The visitor never sees an error.
//
// Everything outside (database, AI, brief) comes in through `deps`, so the
// tests can pass pretend ones: tests/intake-chat.test.ts.
import "server-only";
import type { RunAiJobInput, RunAiJobResult } from "../ai/run";
import type { AiMessage } from "../ai/providers";
import {
  chatInstructions, cleanReasons, priceCheck, readChatData, splitAnswer,
  type ChatData, type OfferInfo, type PlanItem,
} from "./format";
import { CHAT_CLOSING, CHAT_CLOSING_BOOKED, CHAT_CLOSING_CONTACT, CHAT_CLOSING_DONE, CHAT_CLOSING_PAY, CHAT_CLOSING_SESSION, CHAT_PRICE_FALLBACK, chatIsOver, askedNote, paceNote } from "./pace";
import { checkoutFor, orderFor, viewOf, type Checkout, type Shop } from "./checkout";
import type { OrderDraft } from "../orders/order";
import { allDelivery } from "../orders/words";
import { planCardText, type PlanCard } from "./plan-card";
import { soFarNote, updateSoFar, type SoFar } from "./so-far";
import type { ChatRequest } from "./validate";

export const FIT_RULES_KEY = "intake_chat.fit_rules";
// How much of the chat the model sees: the newest 40 entries is plenty for a
// sales chat and keeps the cost per reply bounded.
const HISTORY = 40;

// One line of the saved transcript (intake_sessions.transcript).
export type TranscriptEntry = {
  role: "user" | "assistant";
  text: string;
  at: string;
  plan?: PlanCard; // "Your plan", shown under this reply
  soFar?: SoFar; // the live card beside the chat, when this reply changed it
  order?: OrderDraft; // what they would buy, as this reply left it
  offerBooking?: true; // their choices (pay, book, or the open times) were shown under this reply
};

// The chat, as this module needs it.
export type SessionRow = {
  id: string;
  user_id: string | null;
  org_id: string | null;
  chat_mode: "ai" | "scripted";
  ai_conversation_id: string | null;
  transcript: TranscriptEntry[];
  has_budget: boolean;
  review_starts_at: string | null; // when their free Clarity Call is, once booked
  paid_session_at?: string | null; // when their paid Strategy Session is, once paid
  contact_left: boolean; // they left their name and email for the team
  consented?: boolean; // their consent to the AI notice is saved on this chat
};

// What chatTurn saves in one step (public.intake_chat_save).
export type TurnChanges = {
  entries: TranscriptEntry[];
  answers?: Record<string, string | number | boolean>;
  budget?: { low_cents: number; high_cents: number | null };
  mode?: "ai" | "scripted";
  conversation?: string;
};

export interface IntakeStore {
  loadSession(id: string): Promise<SessionRow | null>;
  startSession(userId: string, referralCode: string | null, trafficSource: Record<string, string> | null, consent?: string | null): Promise<string>;
  // Saves the consent on a chat that has none yet.
  saveConsent(sessionId: string, userId: string, version: string): Promise<void>;
  saveTurn(sessionId: string, userId: string, changes: TurnChanges): Promise<void>;
  // Saves the Live plan and returns its id.
  savePlan(sessionId: string, recommendations: PlanItem[], alternatives: PlanItem[]): Promise<string>;
  planId(sessionId: string): Promise<string | null>;
  loadOffers(): Promise<OfferInfo[]>;
  loadPrompt(key: string): Promise<{ version: number; body: string } | null>;
  audit(action: string, orgId: string | null, targetId: string, summary: string, details: Record<string, unknown>): Promise<void>;
}

export type ChatDeps = {
  store: IntakeStore;
  runAi: (input: RunAiJobInput) => Promise<RunAiJobResult>;
  scheduleBrief: (sessionId: string) => void; // rewrite the brief after the response
  // What can be paid for online right now; null or left out: nothing (see checkout.ts).
  shop?: () => Promise<Shop | null>;
  owned?: (orgId: string) => Promise<string[]>; // what this customer already bought from us (catalog keys)
  openTimes: () => Promise<string[] | null>; // Clarity Call times to show (null: calendar not available)
  // The chat on the portal's order page (src/lib/orders/portal.ts): a signed-in
  // customer's company, and what we already know about them.
  customer?: { orgId: string; about: string };
  now?: () => Date;
};

// What the site gets back (the route adds ok: true). See docs/intake-chat-api.md.
export type ChatResult =
  | { mode: "scripted"; intakeSessionId: string; livePlanId: string | null }
  | {
      mode: "ai";
      intakeSessionId: string;
      livePlanId: string | null;
      reply: string;
      // Listed offers carry their price; quoted ones never do.
      recommendations?: { offer: string; name: string; reason: string; listedPriceCents?: number }[];
      alternatives?: { offer: string; name: string; reason: string; listedPriceCents?: number }[];
      askBudget?: true;
      plan?: PlanCard;
      soFar?: SoFar; // the whole live card, when this reply changed it
      // With offerBooking: the open times. Empty when the calendar has none or
      // cannot be reached: the page then shows the name and email form.
      offerBooking?: true;
      bookingTimes?: string[];
      // With offerBooking, when they can pay online: the two ways to go on.
      checkout?: Checkout;
    };

// The transcript as model messages. Providers expect the first message to
// come from the person, so any opening chat lines are skipped.
export function toMessages(entries: TranscriptEntry[]): AiMessage[] {
  const recent = entries.slice(-HISTORY);
  const first = recent.findIndex((e) => e.role === "user");
  return first < 0 ? [] : recent.slice(first).map((e) => ({ role: e.role, content: e.text }));
}

// What the visitor has on screen besides the words, so the AI does not show
// the same plan twice, offer times after one is booked, or invite the visitor
// to pick a time when the page has none to show.
function shownNote(session: SessionRow, hasTimes: boolean, canPay: boolean, canOrder: boolean, customer?: ChatDeps["customer"]): string | null {
  const portal = (text: string) => `(Note from the MioDio portal, not from the visitor: ${text})`;
  if (customer) {
    const seen = session.transcript.some((e) => e.order) ? "Their order is on their screen already. Send \"order\" again only if it changes." : "";
    return portal(`this is not a website visitor but an existing customer, signed in to their own MioDio portal on the page "Order something new". Talk to them as someone you know, and never ask for what is written here. ${customer.about} They don't need a free Clarity Call to order, so don't steer them to one. When you send "order", it appears beside the chat with its prices, and they can review and buy it there right away. Also on the page: the price list, the care plans (they start those there, never in "order"), and a "Talk to a person" button for a free call or a message to the team. Point them to that button when they want a person or you can't help. ${seen}`.trim());
  }
  if (session.paid_session_at) {
    return portal("their Strategy Session is paid, booked and confirmed. Do not offer times or payment again. Answer what they ask, briefly.");
  }
  if (session.review_starts_at) {
    return portal("their free Clarity Call is booked and confirmed. Do not offer times again. Answer what they ask, briefly.");
  }
  const card = session.transcript.findLast((e) => e.plan)?.plan;
  const plan = card ? `They can already see their plan. It says: ${planCardText(card)}. Send "plan" again only if it changes.` : "";
  if (canOrder) {
    return portal(`they can order online. When you show the plan or set "offerBooking": true, their choices appear under your reply: a button to book a free Clarity Call first, and under it a small link to skip the call, which shows their order with its prices and lets them buy it right away. A Strategy Session has its own page, where they pay and pick a time. ${card ? `Those choices are on their screen already. ${plan} Send "order" again only if it changes.` : ""}`.trim());
  }
  if (canPay) {
    return portal(`they can pay online. When you show the plan or set "offerBooking": true, their choices appear under your reply: start now (only for a service with a listed price that is on their plan), book and pay for a Strategy Session, and a small link for the free Clarity Call. ${card ? `Those choices are on their screen already. ${plan}` : ""}`.trim());
  }
  // Without this, the AI sent visitors to a paid session the page cannot sell
  // them, or told them that online payment is off (test chats, 2026-12-31).
  if (hasTimes) {
    return portal(`nothing can be paid for or booked online here except the free Clarity Call. When you set "offerBooking": true, its open times appear under your reply, so that call is the next step to invite them to, whatever the service. You may explain what a Strategy Session is, but do not tell them to book or pay for one below. Never mention that something is switched off. ${card ? `The open times are on their screen already. ${plan}` : ""}`.trim());
  }
  if (session.contact_left) {
    return portal(`they already left their name and email, and someone on the team will get in touch to find a time for their free Clarity Call. Do not ask for their details again and do not offer times. ${plan}`.trim());
  }
  return portal(`the calendar has no open times to show right now, so do not say times are below or ask them to pick one. When you would do that, still set "offerBooking": true: a short form for their name and email then appears under your reply. Ask them to fill it in so someone on the team can get in touch and find a time for the free Clarity Call. ${plan}`.trim());
}

// Everything the visitor typed: amounts in it may be repeated to them.
const personText = (entries: TranscriptEntry[]) => entries.filter((e) => e.role === "user").map((e) => e.text).join("\n");

// The plan lines for the site: names from the catalog, price only when listed.
function forSite(items: PlanItem[] | null, offers: OfferInfo[]) {
  if (!items) return undefined;
  const byKey = new Map(offers.map((o) => [o.key, o]));
  return items.map((i) => {
    const o = byKey.get(i.offer)!;
    return {
      offer: i.offer, name: o.name, reason: i.reason,
      ...(o.pricing === "listed" && o.priceCents !== null ? { listedPriceCents: o.priceCents } : {}),
    };
  });
}

// The note added for the one retry after a bad answer. It reads as the
// portal speaking, not the visitor.
const RETRY_NOTE = {
  order: "(Note from the MioDio portal, not from the visitor: your last reply stated a dollar amount that is not in the price list, not the exact total of the \"order\" you sent, and not a figure the visitor typed. Write the reply again without that amount, and send the order again. Keep the same answer format.)",
  price: "(Note from the MioDio portal, not from the visitor: your last reply stated a dollar amount that is not a listed catalog price or a figure the visitor typed. Write the reply again without it. AI Fibers and Custom Software are quoted by the team. Keep the same answer format.)",
  format: "(Note from the MioDio portal, not from the visitor: your last reply was empty or missing its text. Write the reply again in the required answer format.)",
} as const;

type Attempt = { ok: true; text: string; conversationId: string } | { paused: true };

export async function chatTurn(
  input: ChatRequest & { userId: string },
  deps: ChatDeps,
): Promise<ChatResult | { notFound: true }> {
  const { store } = deps;
  // Everything that does not depend on the chat is looked up while the chat
  // itself is loaded: the visitor is waiting. A failed lookup is reported
  // where its answer is used (the empty catch only stops Node from
  // complaining when an early return below never uses it).
  const early = <T>(lookup: Promise<T>): Promise<T> => { lookup.catch(() => {}); return lookup; };
  const offersSoon = early(store.loadOffers());
  const rulesSoon = early(store.loadPrompt(FIT_RULES_KEY));
  const openSoon = early(deps.openTimes());
  const shopSoon = deps.shop ? early(deps.shop()) : null;
  const now = () => (deps.now ?? (() => new Date()))().toISOString();

  // 1. The visitor's own chat. Someone else's id answers exactly like an
  //    unknown one, so nobody can probe for other people's chats.
  let session: SessionRow | null;
  if (input.intakeSessionId) {
    session = await store.loadSession(input.intakeSessionId);
    if (!session || session.user_id !== input.userId) return { notFound: true };
    // On the order page, only the chats of the company they are ordering for.
    if (deps.customer && session.org_id !== deps.customer.orgId) return { notFound: true };
    // Chats from before the notice existed: save the consent before anything
    // goes to the AI.
    if (input.consent && !session.consented) await store.saveConsent(session.id, input.userId, input.consent);
  } else {
    const id = await store.startSession(input.userId, input.referralCode, input.trafficSource, input.consent ?? null);
    session = { id, user_id: input.userId, org_id: deps.customer?.orgId ?? null, chat_mode: "ai", ai_conversation_id: null, transcript: [], has_budget: false, review_starts_at: null, contact_left: false };
  }
  const visitor: TranscriptEntry = { role: "user", text: input.message, at: now() };
  const base: TurnChanges = {
    entries: [visitor],
    ...(input.answers ? { answers: input.answers } : {}),
    ...(input.budget ? { budget: { low_cents: input.budget.lowCents, high_cents: input.budget.highCents } } : {}),
  };
  const offers = await offersSoon;
  const afterSave = () => { if (session.org_id) deps.scheduleBrief(session.id); };

  // The scripted chat: save the answer (and the script's own cards) and
  // tell the site to carry on with its script.
  const scripted = async (): Promise<ChatResult> => {
    await store.saveTurn(session.id, input.userId, { ...base, mode: "scripted" });
    let planId: string | null;
    if (input.recommendations) {
      const keys = new Set(offers.map((o) => o.key));
      const typed = personText([...session.transcript, visitor]);
      const recs = cleanReasons(input.recommendations.filter((r) => keys.has(r.offer)), offers, typed) ?? [];
      planId = await store.savePlan(session.id, recs, []);
    } else {
      planId = await store.planId(session.id);
    }
    afterSave();
    return { mode: "scripted", intakeSessionId: session.id, livePlanId: planId };
  };

  // 2. Already scripted in this chat, or no fit rules to work from.
  if (session.chat_mode === "scripted") return scripted();
  // The open times are looked up BEFORE the AI answers, so its words always
  // match what the page shows under them. Nothing to look up once it is booked.
  // (A customer can order all the same, also with a call coming up.)
  const booked = !deps.customer && (!!session.review_starts_at || !!session.paid_session_at);
  const [rules, open, shop] = await Promise.all([rulesSoon, booked ? [] : openSoon, booked ? null : shopSoon]);
  if (!rules) return scripted();
  const times = open ?? [];
  // What they can pay for, for the plan they see (the newest one).
  const list = shop?.list?.offers ?? [];
  const owned = list.length && session.org_id && deps.owned ? await deps.owned(session.org_id) : [];
  const plannedKeys = (plan: PlanCard | null) => (plan ?? session.transcript.findLast((e) => e.plan)?.plan)?.items.map((i) => i.offer) ?? [];
  const lastOrder = session.transcript.findLast((e) => e.order)?.order ?? null;
  const checkout = (plan: PlanCard | null, order: OrderDraft | null) => shop && checkoutFor(shop, offers, plannedKeys(plan), order, owned);
  const canPay = checkout(null, lastOrder) !== null;
  // Is there still something to offer? A payment or times, or else the name and email form (once).
  const canOffer = !booked && (canPay || times.length > 0 || !session.contact_left);
  const choices = (plan: PlanCard | null, order: OrderDraft | null) => {
    const pay = checkout(plan, order);
    return { offerBooking: true as const, bookingTimes: times, ...(pay ? { checkout: pay } : {}) };
  };

  // 3. A chat that has used up its AI replies: save the message and close,
  //    without an AI call (and without rewriting the brief, which costs one).
  const transcript = [...session.transcript, visitor];
  const visitorMessages = transcript.filter((e) => e.role === "user").length;
  if (chatIsOver(visitorMessages)) {
    const reply = session.paid_session_at ? CHAT_CLOSING_SESSION : session.review_starts_at ? CHAT_CLOSING_BOOKED
      : canPay ? CHAT_CLOSING_PAY : times.length ? CHAT_CLOSING : session.contact_left ? CHAT_CLOSING_DONE : CHAT_CLOSING_CONTACT;
    await store.saveTurn(session.id, input.userId, {
      ...base, entries: [visitor, { role: "assistant", text: reply, at: now(), ...(canOffer ? { offerBooking: true as const } : {}) }],
    });
    return {
      mode: "ai", intakeSessionId: session.id, livePlanId: await store.planId(session.id), reply,
      ...(canOffer ? choices(null, lastOrder) : {}),
    };
  }

  //    Otherwise ask the AI, with a reminder about length when it is time.
  const card = session.transcript.findLast((e) => e.soFar)?.soFar ?? null;
  const asked = askedNote(session.transcript.filter((e) => e.role === "assistant").map((e) => e.text));
  const note = [paceNote(visitorMessages), asked, shownNote(session, times.length > 0, canPay, list.length > 0, deps.customer), card && soFarNote(card)].filter(Boolean).join("\n") || null;
  const typed = personText(transcript);
  const request: RunAiJobInput = {
    job: "intake_chat",
    conversationId: session.ai_conversation_id ?? undefined,
    orgId: session.org_id,
    intakeSessionId: session.id,
    instructions: chatInstructions(rules.body, offers, list, shop?.list ? allDelivery(shop.list.settings) : [], shop?.list?.bots),
    messages: [...toMessages(transcript), ...(note ? [{ role: "user" as const, content: note }] : [])],
    // Room for the reply AND its data block. Thinking models spend part of
    // this on thinking, and 800 cut replies off mid-JSON on the test site.
    maxOutputTokens: 2000,
    // The visitor is watching the typing dots, so a silent model gives way to
    // the backup after 15 seconds.
    someoneWaits: true,
  };
  const ask = async (extra: AiMessage[] = [], conversationId?: string): Promise<Attempt> => {
    const r = await deps.runAi({ ...request, conversationId: conversationId ?? request.conversationId, messages: [...request.messages, ...extra] });
    return "paused" in r ? { paused: true } : { ok: true, text: r.text, conversationId: r.conversationId };
  };

  let attempt = await ask();
  if ("paused" in attempt) return scripted();
  let { reply, json } = splitAnswer(attempt.text);
  let data: ChatData = readChatData(json, offers, list);
  // The order on screen after this answer, and the guard that knows its total.
  const orderNow = (d: ChatData) => d.order ?? (d.plan && shop ? orderFor(shop, null, d.plan.items.map((i) => i.offer)) : null) ?? lastOrder;
  const guard = () => {
    const order = orderNow(data);
    return priceCheck(reply, data, offers, typed, list, shop?.list && order ? viewOf(shop.list, order, owned) : null);
  };
  let check = guard();

  // 4. One more try for an empty reply or an amount that is not allowed.
  if (!reply || !check.ok) {
    const retry = !reply ? RETRY_NOTE.format : list.length ? RETRY_NOTE.order : RETRY_NOTE.price;
    const second = await ask(
      [{ role: "assistant", content: attempt.text || "(empty)" }, { role: "user", content: retry }],
      attempt.conversationId,
    );
    if (!("paused" in second)) {
      const split = splitAnswer(second.text);
      if (split.reply) {
        attempt = second;
        ({ reply, json } = split);
        data = readChatData(json, offers, list);
        check = guard();
      }
    }
    // Still nothing to show: the scripted chat takes over.
    if (!reply) return scripted();
    if (!check.ok) {
      // Twice over: the fixed line, and an audit entry (amounts and words
      // are not copied into the log, only how many there were).
      reply = CHAT_PRICE_FALLBACK;
      await store.audit("ai.price_fallback", session.org_id, session.id,
        "The Intake Chat stated a price that is not listed twice; the fixed line was shown instead",
        { job: "intake_chat", amounts: check.offending.length });
    }
  }
  data = {
    ...data,
    recommendations: cleanReasons(data.recommendations, offers, typed),
    alternatives: cleanReasons(data.alternatives, offers, typed),
  };

  // A plan always comes with the times (or the form); a booked review is not offered again.
  const offerBooking = (data.offerBooking || data.plan !== null) && canOffer;

  // A new order is saved with the reply: what they buy later is read from there.
  const order = orderNow(data);
  const newOrder = order !== null && order !== lastOrder ? order : null;

  const soFar = updateSoFar(card, data.soFar);

  // 5. Save the turn and the plan. Without a new plan, its id is looked up meanwhile.
  const newPlan = data.recommendations || data.alternatives;
  const oldPlanId = newPlan ? null : early(store.planId(session.id));
  await store.saveTurn(session.id, input.userId, {
    ...base,
    entries: [visitor, {
      role: "assistant", text: reply, at: now(),
      ...(data.plan ? { plan: data.plan } : {}),
      ...(newOrder ? { order: newOrder } : {}),
      ...(soFar ? { soFar } : {}),
      ...(offerBooking ? { offerBooking: true as const } : {}),
    }],
    ...(data.budget && !input.budget ? { budget: { low_cents: data.budget.lowCents, high_cents: data.budget.highCents } } : {}),
    conversation: attempt.conversationId,
  });
  const planId = newPlan
    ? await store.savePlan(session.id, data.recommendations ?? [], data.alternatives ?? [])
    : await oldPlanId;
  afterSave();

  // 6. The answer for the site. The budget question is not asked twice.
  const hasBudget = session.has_budget || !!input.budget || !!data.budget;
  return {
    mode: "ai",
    intakeSessionId: session.id,
    livePlanId: planId,
    reply,
    ...(data.recommendations ? { recommendations: forSite(data.recommendations, offers) } : {}),
    ...(data.alternatives ? { alternatives: forSite(data.alternatives, offers) } : {}),
    ...(data.askBudget && !hasBudget ? { askBudget: true as const } : {}),
    ...(data.plan ? { plan: data.plan } : {}),
    ...(soFar ? { soFar } : {}),
    ...(offerBooking ? choices(data.plan, order) : {}),
  };
}
