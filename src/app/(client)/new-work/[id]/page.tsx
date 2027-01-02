// One new-work request (/new-work/<id>).
//   * While the client who started it is answering: the AI interview on
//     the left (one question at a time) and the draft scope beside it, with
//     "Send to the team". The scope never shows a price.
//   * While the AI is paused (the request is on the form): the same four
//     questions as plain fields, so the client can still send it. No error
//     is ever shown (Build spec flow 11 step 4).
//   * Once sent: the scope and the interview, read-only, and what happens
//     next (the team prices and sends a quote, under Quotes & agreements).
// Row-level security decides who sees it: the company's own people only.
import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getRequest, offerNames } from "@/lib/new-work/queries";
import { readNotice } from "@/lib/new-work/notices";
import { replyNewWorkAction, submitNewWorkAction } from "@/lib/new-work/actions";
import { agreedToAiNotice } from "@/lib/ai-notice/agreement";
import type { Locale } from "@/i18n/locales";
import { AiNotice, AiSavedLabel } from "@/components/assistant/ai-notice";
import { Card } from "@/components/client/parts";
import { ScopeList } from "@/components/new-work/scope";
import { SubmitButton } from "@/components/new-work/submit-button";
import { NoticeBar, RequestStatusPill } from "@/components/new-work/parts";

const field = "w-full rounded-2xl border border-hair bg-surface-2 px-4 py-3 placeholder:text-ink-3 focus:border-blue focus:outline-none";
const primary = "rounded-full bg-blue px-5 py-2.5 font-medium text-white hover:opacity-90";

export default async function NewWorkRequestPage({ params, searchParams }: PageProps<"/new-work/[id]">) {
  const { id } = await params;
  const { claims, state } = await guardPage(`/new-work/${id}`);
  const t = await getTranslations("newWork.client");
  const format = await getFormatter();
  const notice = readNotice(await searchParams);
  const back = <Link href="/new-work" className="text-sm text-ice hover:underline"><span aria-hidden="true">← </span>{t("back")}</Link>;
  const request = await getRequest(id);
  if (!request) return <div className="flex flex-col gap-4">{back}<Card><p className="text-ink-2">{t("notFound")}</p></Card></div>;

  const names = await offerNames();
  // Only the client who started it answers, and never while viewing as.
  const mine = !state.viewingAs && typeof claims?.sub === "string" && claims.sub === request.requestedBy;
  const answering = mine && request.status === "interviewing";
  const tn = await getTranslations("assistant.notice");
  const locale = (await getLocale()) as Locale;
  const agreed = await agreedToAiNotice();
  // The box for the next answer. Without agreement to the AI notice, the
  // answer leads to the plain form (src/lib/new-work/interview.ts).
  const replyForm = (
    <form action={replyNewWorkAction} className="flex flex-col gap-3">
      <input type="hidden" name="request" value={request.id} />
      <textarea name="message" required maxLength={2000} rows={3} aria-label={t("answer")}
        placeholder={t("answerPlaceholder")} className={field} />
      <div><SubmitButton pending={t("thinking")} className={primary}>{t("reply")}</SubmitButton></div>
    </form>
  );
  const scopeCard = (
    <Card title={t("scopeTitle")}>
      <ScopeList scope={request.scope} offerNames={names} />
      {answering && request.mode === "ai" && (
        <form action={submitNewWorkAction} className="mt-5 flex flex-col gap-2 border-t border-hair pt-4">
          <input type="hidden" name="request" value={request.id} />
          <SubmitButton pending={t("sending")} className={primary}>{t("send")}</SubmitButton>
          <p className="text-xs text-ink-3">{t("sendHint")}</p>
        </form>
      )}
    </Card>
  );

  const transcript = request.transcript.length > 0 && (
    <ol className="flex flex-col gap-3" aria-label={t("interview")}>
      {request.transcript.map((e, i) => (
        <li key={i} className={e.role === "user" ? "flex justify-end" : "flex"}>
          <p className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 ${
            e.role === "user" ? "bg-blue text-white" : "border border-hair bg-surface-2 text-ink"}`}>
            {e.role === "assistant" && <span className="mb-1 block font-mono text-[10px] uppercase tracking-[0.15em] text-ink-3">{t("aiLabel")}</span>}
            {e.text}
          </p>
        </li>
      ))}
    </ol>
  );

  return (
    <div className="flex flex-col gap-5">
      {back}
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{request.scope.title || t("untitled")}</h1>
        <RequestStatusPill status={request.status} />
      </header>
      <NoticeBar notice={notice} />

      {answering && request.mode === "form" ? (
        // The AI is paused: the same questions as plain fields.
        <Card title={t("formTitle")}>
          <p className="mb-4 text-ink-2">{t(agreed ? "formIntro" : "formIntroNoAi")}</p>
          <form action={submitNewWorkAction} className="flex flex-col gap-4">
            <input type="hidden" name="request" value={request.id} />
            <input type="hidden" name="form" value="1" />
            <label className="flex flex-col gap-2"><span className="text-ink-2">{t("fields.title")}</span>
              <input name="title" maxLength={120} defaultValue={request.scope.title ?? ""} className={field} /></label>
            {(["task", "tools", "volume", "deadline"] as const).map((k) => (
              <label key={k} className="flex flex-col gap-2"><span className="text-ink-2">{t(`fields.${k}`)}</span>
                <textarea name={k} maxLength={2000} rows={k === "task" ? 4 : 2} required={k === "task"}
                  placeholder={t(`placeholders.${k}`)} defaultValue={request.scope[k] ?? ""} className={field} /></label>
            ))}
            <div><SubmitButton pending={t("sending")} className={primary}>{t("send")}</SubmitButton></div>
            <p className="text-sm text-ink-3">{t("noPrice")}</p>
          </form>
        </Card>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
          <Card title={t("interview")}>
            {transcript || <p className="text-ink-2">{t("noInterview")}</p>}
            {answering && (
              <div className="mt-5 flex flex-col gap-3 border-t border-hair pt-4">
                {agreed ? <><AiSavedLabel locale={locale} />{replyForm}</>
                  : <AiNotice locale={locale} declined={tn("declinedNewWork")}>{replyForm}</AiNotice>}
              </div>
            )}
            {!answering && request.status === "interviewing" && <p className="mt-4 text-sm text-ink-3">{t("teammate")}</p>}
          </Card>
          <div className="flex flex-col gap-5">
            {scopeCard}
            {request.status !== "interviewing" && (
              <Card>
                <p className="text-ink-2">
                  {t("sentOn", { date: format.dateTime(new Date(request.submittedAt ?? request.createdAt), { dateStyle: "medium" }) })}
                </p>
                <p className="mt-2 text-ink-2">{t("next")}</p>
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
