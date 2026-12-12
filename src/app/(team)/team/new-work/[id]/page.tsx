// One new-work request for the team (/team/new-work/<id>): the client's
// draft scope and interview, and "Create quote draft" for a staff member
// with quotes.draft. The AI then drafts quote lines WITHOUT prices for
// quoted offers and a draft quote opens in /team/quotes, linked back here;
// a person prices and approves every quote (Build spec flow 5 steps 2-4).
// When the AI is paused (flow 11 step 4) the page says "AI is paused"
// instead of an AI draft, and the quote can be started by hand.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getRequest, offerNames } from "@/lib/new-work/queries";
import { readNotice } from "@/lib/new-work/notices";
import { createQuoteByHandAction, createQuoteDraftAction } from "@/lib/new-work/actions";
import { Empty, PageHeader, Panel, buttonPrimary, buttonSecondary } from "@/components/team/parts";
import { ScopeList } from "@/components/new-work/scope";
import { SubmitButton } from "@/components/new-work/submit-button";
import { NoticeBar, RequestStatusPill } from "@/components/new-work/parts";

export default async function TeamNewWorkRequestPage({ params, searchParams }: PageProps<"/team/new-work/[id]">) {
  const { id } = await params;
  await guardPage(`/team/new-work/${id}`);
  const t = await getTranslations("newWork.team");
  const format = await getFormatter();
  const notice = readNotice(await searchParams);
  const request = await getRequest(id);
  if (!request) {
    return <><PageHeader eyebrow={t("eyebrow")} title={t("title")} /><Panel><Empty>{t("notFound")}</Empty></Panel></>;
  }
  const [names, mayDraft] = await Promise.all([offerNames(), can("quotes.draft", request.orgId)]);
  // The AI did not write this scope (the client used the form), or the
  // last "Create quote draft" found it paused.
  const interviewPaused = request.mode === "form";
  const draftPaused = !request.quoteId && !!request.quoteDraftPausedAt;
  const open = request.status === "submitted" && !request.quoteId;

  return (
    <>
      <Link href="/team/new-work" className="mb-3 inline-block text-sm text-ice hover:underline"><span aria-hidden="true">← </span>{t("back")}</Link>
      <PageHeader eyebrow={request.orgName ?? t("eyebrow")} title={request.scope.title || t("untitled")}
        right={<RequestStatusPill status={request.status} />}
        summary={request.submittedAt ? t("sentOn", { date: format.dateTime(new Date(request.submittedAt), { dateStyle: "medium" }) }) : undefined} />
      <NoticeBar notice={notice} />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex flex-col gap-5">
          <Panel title={t("scopeTitle")}>
            {interviewPaused && (
              <p role="status" className="mb-4 rounded-xl border border-amber/40 bg-amber/10 px-4 py-2.5 text-sm text-amber">{t("interviewPaused")}</p>
            )}
            <ScopeList scope={request.scope} offerNames={names} />
          </Panel>
          <Panel title={t("interview")}>
            {request.transcript.length === 0 ? <Empty>{t("noInterview")}</Empty> : (
              <ol className="flex flex-col gap-3 text-sm">
                {request.transcript.map((e, i) => (
                  <li key={i}>
                    <span className="font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">{e.role === "user" ? t("client") : t("ai")}</span>
                    <p className="mt-0.5 whitespace-pre-wrap text-ink-2">{e.text}</p>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>

        <Panel title={t("quoteTitle")}>
          {request.quoteId ? (
            <Link href={`/team/quotes/${request.quoteId}`} className={buttonPrimary}>{t("openQuote")}</Link>
          ) : !open ? <Empty>{t("notSent")}</Empty> : !mayDraft ? <Empty>{t("notAllowed")}</Empty> : (
            <div className="flex flex-col gap-3">
              {draftPaused ? (
                <p role="status" className="rounded-xl border border-amber/40 bg-amber/10 px-4 py-2.5 text-sm text-amber">{t("aiPaused")}</p>
              ) : <p className="text-sm text-ink-2">{t("draftHint")}</p>}
              <form action={createQuoteDraftAction}>
                <input type="hidden" name="request" value={request.id} />
                <SubmitButton pending={t("drafting")} className={buttonPrimary}>{draftPaused ? t("tryAgain") : t("createDraft")}</SubmitButton>
              </form>
              {draftPaused && (
                <form action={createQuoteByHandAction}>
                  <input type="hidden" name="request" value={request.id} />
                  <SubmitButton pending={t("drafting")} className={buttonSecondary}>{t("byHand")}</SubmitButton>
                </form>
              )}
              <p className="text-xs text-ink-3">{t("personPrices")}</p>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
