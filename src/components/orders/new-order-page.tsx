// "Order something new" (/new-work) once the price list is on sale: the AI
// chat, the price list, their order, "Talk to a person", the care plans, their
// earlier chats and their earlier requests. The server side loads everything;
// src/components/orders/order-desk.tsx does the rest in the browser.
import Link from "next/link";
import type { ReactNode } from "react";
import { getFormatter, getTranslations } from "next-intl/server";
import { can } from "@/lib/auth/permissions";
import { isBillingConfigured } from "@/lib/billing/config";
import type { Requester } from "@/lib/new-work/requester";
import type { PriceList } from "@/lib/orders/place";
import { freeDays, lastDetails, myChats, runningPlan } from "@/lib/orders/portal";
import { sessionPrices } from "@/lib/intake/no-chat";
import { lastOrder } from "@/lib/orders/portal-words";
import { loadOwned } from "@/lib/orders/store";
import { getMyName } from "@/lib/profile/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { Card } from "@/components/client/parts";
import { SessionCard } from "@/components/session/session-card";
import { CarePlans, type PlanChoice } from "./care-plans";
import { OrderDesk } from "./order-desk";

export async function NewOrderPage({ who, agreed, list, chatId, requests }: {
  who: Requester; list: PriceList;
  agreed: boolean; // to the AI notice: without it the chat stays closed
  chatId: string | null; // "Continue this chat"
  requests: ReactNode; // their earlier requests, as the page already shows them
}) {
  const t = await getTranslations("orderNew");
  const format = await getFormatter();
  const db = createAdminClient();
  const [owned, chats, name, details, plan, mayPlan, session] = await Promise.all([
    loadOwned(db, who.orgId), myChats(), getMyName(), lastDetails(db, who.orgId),
    runningPlan(who.orgId), can("billing.manage_plan", who.orgId), sessionPrices(db),
  ]);
  // Only their own chat, about this company, can go on.
  const open = chats.find((c) => c.id === chatId && c.own && c.orgId === who.orgId) ?? null;
  const care: PlanChoice[] = await Promise.all(list.offers.filter((o) => o.monthly).map(async (o) => ({
    key: o.key, name: o.name, description: o.description, cents: o.unitCents,
    free: (await freeDays(db, who.orgId, o.key, owned)) > 0,
  })));
  return (
    <>
      <header className="mb-6 lg:mb-8">
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
        <p className="mt-2 max-w-2xl text-ink-2">{t("summary")}</p>
      </header>
      <OrderDesk key={open?.id ?? "new"} offers={list.offers.filter((o) => !o.monthly)} bots={list.bots} settings={list.settings} owned={owned}
        agreed={agreed} chat={open && { id: open.id, lines: open.entries.map(({ role, text }) => ({ role, text })), order: lastOrder(open.entries) }}
        details={{ name: name ?? "", ...details, company: details.company || who.orgName }}>
        {session && <SessionCard {...session} />}
        {isBillingConfigured() && care.length > 0 && (
          <CarePlans plans={care} state={plan ? "has" : mayPlan ? "open" : "ownerOnly"} />
        )}
        {chats.length > 0 && (
          <Card title={t("chats.title")}>
            <p className="mb-2 text-ink-2">{t("chats.intro")}</p>
            <ul className="flex flex-col divide-y divide-hair">
              {chats.map((c) => (
                <li key={c.id} className="flex items-baseline gap-4 py-3">
                  <Link href={`/new-work/chats/${c.id}`} className="min-w-0 flex-1 truncate font-medium text-blue hover:underline">
                    {c.entries.find((e) => e.role === "user")?.text ?? t("chats.title")}
                  </Link>
                  <span className="shrink-0 text-sm text-ink-3">{format.dateTime(new Date(c.lastActivity), { dateStyle: "medium" })}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
        {requests}
      </OrderDesk>
    </>
  );
}
