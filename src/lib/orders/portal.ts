// The portal's "Order something new" page (/new-work), outside world: what the
// page shows, and the deps of its chat. It is the same chat (src/lib/intake)
// and the same ordering (./place.ts) as on the website, for a signed-in
// customer and their own company.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAuth } from "../auth/session";
import { listSubscriptions } from "../billing/queries";
import { listProjects } from "../client/queries";
import type { ChatDeps, TranscriptEntry } from "../intake/chat";
import { check, realChatDeps } from "../intake/store";
import type { Requester } from "../new-work/requester";
import { getMyName } from "../profile/queries";
import { aboutCustomer } from "./portal-words";
import { loadOwned, loadPriceList } from "./store";

export type MyChat = { id: string; createdAt: string; lastActivity: string; orgId: string | null; own: boolean; entries: TranscriptEntry[] };

// Every chat of the signed-in person, newest first, also those from before
// they had a login (my_chats(), migration 20270102130000).
export async function myChats(): Promise<MyChat[]> {
  const { supabase } = await getAuth();
  const rows = check(await supabase.rpc("my_chats")) as {
    id: string; created_at: string; last_activity_at: string; org_id: string | null; own: boolean; transcript: TranscriptEntry[];
  }[];
  return rows.map((r) => ({
    id: r.id, createdAt: r.created_at, lastActivity: r.last_activity_at, orgId: r.org_id, own: r.own,
    entries: r.transcript.filter((e) => typeof e?.text === "string"),
  }));
}

// A new chat that belongs to the customer and their company from the start.
export async function startCustomerChat(db: SupabaseClient, who: Requester): Promise<string> {
  return (check(await db.from("intake_sessions").insert({
    user_id: who.userId, org_id: who.orgId, traffic_source: { source: "portal" },
    email: who.email, email_confirmed_at: who.email ? new Date().toISOString() : null,
  }).select("id").single()) as { id: string }).id;
}

// A plan that runs, or waits for its first payment.
export const runningPlan = async (orgId: string) =>
  (await listSubscriptions(orgId)).find((p) => p.status !== "canceled" && p.status !== "incomplete_expired") ?? null;

export async function customerChatDeps(db: SupabaseClient, who: Requester, chatId: string | null): Promise<ChatDeps> {
  const real = realChatDeps(db);
  const [list, owned, offers, plan, projects, name, chats] = await Promise.all([
    loadPriceList(db), loadOwned(db, who.orgId), db.from("offers").select("id, key, name").then((r) => check(r) as { id: string; key: string; name: string }[]),
    runningPlan(who.orgId), listProjects(who.orgId), getMyName(), myChats(),
  ]);
  const nameOf = (match: (o: { id: string; key: string }) => boolean) => offers.find(match)?.name;
  return {
    ...real,
    store: { ...real.store, startSession: () => startCustomerChat(db, who) },
    scheduleBrief: () => {}, // the brief is written when they book a call, not after every message
    openTimes: async () => [], // calls are booked with "Talk to a person", beside the chat
    shop: async () => list && { canBuy: false, buyable: [], minutes: { remote: 0, onsite: 0 }, times: { remote: [], onsite: [] }, list },
    owned: async () => owned,
    customer: {
      orgId: who.orgId,
      about: aboutCustomer({
        name, company: who.orgName, projects,
        bought: owned.flatMap((key) => nameOf((o) => o.key === key) ?? []),
        carePlan: (plan && nameOf((o) => o.id === plan.offer_id)) ?? null,
        earlier: chats.filter((c) => c.id !== chatId).map((c) => c.entries),
      }, offers),
    },
  };
}

// The company details of their last agreement, so they type them once.
export async function lastDetails(db: SupabaseClient, orgId: string) {
  const row = check(await db.from("quotes").select("signer_title, client_legal_name, client_entity, client_address")
    .eq("org_id", orgId).not("client_legal_name", "is", null).not("client_address", "is", null)
    .order("created_at", { ascending: false }).limit(1).maybeSingle()) as {
      signer_title: string | null; client_legal_name: string; client_entity: string | null; client_address: string } | null;
  return { title: row?.signer_title ?? "", company: row?.client_legal_name ?? "", entity: row?.client_entity ?? "", address: row?.client_address ?? "" };
}

// The first month of Checkup + Playbooks is free with a build, once: 30 days,
// or 0 when it doesn't apply.
export async function freeDays(db: SupabaseClient, orgId: string, offerKey: string, owned: string[]): Promise<number> {
  if (offerKey !== "care_checkup" || !owned.some((k) => /^(mcc_(starter|full)|fiber_(?!extra_app)\w+|software_(small_app|job_tracker))$/.test(k))) return 0;
  const offer = check(await db.from("offers").select("id").eq("key", offerKey).single()) as { id: string };
  return (await listSubscriptions(orgId)).some((p) => p.offer_id === offer.id) ? 0 : 30;
}
