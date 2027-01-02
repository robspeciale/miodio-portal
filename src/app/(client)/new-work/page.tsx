// Request new work (/new-work): the client describes a new need and the AI
// interviews them about it (Build spec flow 5 step 1). This page lists the
// company's requests and holds the box to start a new one. Starting needs
// newwork.request (Owners and Members of a client company); anyone in the
// company may read the list. Once the price list is on sale, whoever may start
// one gets "Order something new" instead (src/components/orders), with prices.
import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { getAuth, guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getCurrentOrg } from "@/lib/client/queries";
import { listOrgRequests } from "@/lib/new-work/queries";
import { readNotice } from "@/lib/new-work/notices";
import { startNewWorkAction } from "@/lib/new-work/actions";
import { requester } from "@/lib/new-work/requester";
import { loadPriceList } from "@/lib/orders/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { agreedToAiNotice } from "@/lib/ai-notice/agreement";
import type { Locale } from "@/i18n/locales";
import { AiNotice, AiSavedLabel } from "@/components/assistant/ai-notice";
import { Card } from "@/components/client/parts";
import { NewOrderPage } from "@/components/orders/new-order-page";
import { SubmitButton } from "@/components/new-work/submit-button";
import { NoticeBar, RequestStatusPill } from "@/components/new-work/parts";

export default async function NewWorkPage({ searchParams }: PageProps<"/new-work">) {
  await guardPage("/new-work");
  const t = await getTranslations("newWork.client");
  const format = await getFormatter();
  const search = await searchParams;
  const notice = readNotice(search);
  const org = await getCurrentOrg();
  if (!org) return <Card><p className="text-ink-2">{t("noOrg")}</p></Card>;

  const { state } = await getAuth();
  const [requests, mayRequest, agreed] = await Promise.all([listOrgRequests(org.id), can("newwork.request", org.id), agreedToAiNotice()]);
  const tn = await getTranslations("assistant.notice");
  const locale = (await getLocale()) as Locale;
  const list = (
    <Card title={t("listTitle")}>
      {requests.length === 0 ? <p className="text-ink-2">{t("none")}</p> : (
        <ul className="flex flex-col divide-y divide-hair">
          {requests.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
              <Link href={`/new-work/${r.id}`} className="font-medium text-blue hover:underline">
                {r.scope.title || t("untitled")}
              </Link>
              <RequestStatusPill status={r.status} />
              <span className="ml-auto text-sm text-ink-3">{format.dateTime(new Date(r.createdAt), { dateStyle: "medium" })}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );

  const who = await requester();
  const prices = who && await loadPriceList(createAdminClient());
  if (who && prices) return (
    <NewOrderPage who={who} agreed={agreed} list={prices} chatId={typeof search.chat === "string" ? search.chat : null} requests={requests.length > 0 && list} />
  );

  const startForm = (
    <form action={startNewWorkAction} className="flex flex-col gap-3">
      <label className="flex flex-col gap-2">
        <span className="text-ink-2">{t("describe")}</span>
        <textarea name="message" required maxLength={2000} rows={4} placeholder={t("describePlaceholder")}
          className="w-full rounded-2xl border border-hair bg-surface-2 px-4 py-3 placeholder:text-ink-3 focus:border-blue focus:outline-none" />
      </label>
      <div>
        <SubmitButton pending={t("starting")} className="rounded-full bg-blue px-5 py-2.5 font-medium text-white hover:opacity-90">
          {t("start")}
        </SubmitButton>
      </div>
      <p className="text-sm text-ink-3">{t("noPrice")}</p>
    </form>
  );

  return (
    <>
      <header className="mb-6 lg:mb-8">
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
        <p className="mt-2 text-ink-2">{t("summary")}</p>
      </header>
      <NoticeBar notice={notice} />
      <div className="flex flex-col gap-5 lg:gap-6">
        <Card title={t("startTitle")}>
          {mayRequest && !state.viewingAs ? (
            agreed ? <div className="flex flex-col gap-3"><AiSavedLabel locale={locale} />{startForm}</div>
              // No agreement to the AI yet: ask first. After "Not now" the same
              // box leads to a plain form, and nothing goes to the AI.
              : <AiNotice locale={locale} declined={tn("declinedNewWork")}>{startForm}</AiNotice>
          ) : <p className="text-ink-2">{t("notAllowed")}</p>}
        </Card>

        {list}
      </div>
    </>
  );
}
