// Website chat test (/team/settings/test-chat), on the test site only
// (PORTAL_TEST_TOOLS=1). An admin picks a test lead company and chats as
// that client; the messages go through the real AI Intake Chat. Below the
// chat: what the chat recommends, and the draft quote it made by itself
// when it recommends MioDio Command Center. See src/lib/bots/test-chat-actions.ts.
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/agreements/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { testToolsOn } from "@/lib/bots/test-tools";
import { testChatContact, testChatSend, testLeadCreate } from "@/lib/bots/test-chat-actions";
import { PlanReviewTimes } from "@/components/bots/plan-review";
import { money } from "@/lib/intake/format";
import type { PlanCard } from "@/lib/intake/plan-card";
import { bookedReview, reviewTimes } from "@/lib/intake/store";
import { TestChatMessageBox, TestChatScroll, TestChatSendButton, TestChatSending } from "@/components/bots/test-chat-sending";
import { Empty, Field, PageHeader, Panel, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";

type Line = { role: "user" | "assistant"; text: string; plan?: PlanCard; offerBooking?: true };

export default async function TestChatPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await guardPage("/team/settings/test-chat");
  if (!testToolsOn() || !(await can("settings.manage"))) notFound();
  const t = await getTranslations("teamSettings.testChat");
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");
  const org = isUuid(one(params.org)) ? one(params.org) : "";
  const session = isUuid(one(params.session)) ? one(params.session) : "";
  const error = one(params.error);

  // Admin client: this page is only for admins on the test site.
  const admin = createAdminClient();
  const [{ data: leads }, chat, plan, quote] = await Promise.all([
    admin.from("organizations").select("id, name").eq("status", "lead").order("name").limit(200),
    session ? admin.from("intake_sessions").select("transcript, org_id, contact_requested_at").eq("id", session).maybeSingle() : null,
    session ? admin.from("live_plans").select("recommendations").eq("intake_session_id", session).maybeSingle() : null,
    session ? admin.from("quotes").select("id, proposal_number").eq("intake_session_id", session).maybeSingle() : null,
  ]);
  const lines = ((chat?.data?.org_id === org ? chat.data.transcript : []) as Line[]) ?? [];
  const recs = ((plan?.data?.recommendations ?? []) as { offer: string }[]).map((r) => r.offer);
  const draft = quote?.data as { id: string; proposal_number: number } | null | undefined;

  // Once the chat has offered the free Clarity Call, the open times stay at the
  // end of the chat until one is booked. With no open times, the name and
  // email form is there instead, until it is filled in.
  const offered = lines.some((l) => l.offerBooking);
  const times = offered && !(await bookedReview(session, admin)) ? (await reviewTimes()) ?? [] : null;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary")} />
      {error && <p role="alert" className="mb-4 text-sm text-red">{t(`errors.${["notAllowed", "empty", "notLead", "failed", "aiPaused", "nameEmail"].includes(error) ? error : "failed"}`)}</p>}

      <Panel title={t("pickTitle")}>
        {(leads ?? []).length === 0 ? <Empty>{t("noLeads")}</Empty> : (
          <ul className="flex flex-wrap gap-2">
            {(leads ?? []).map((l) => (
              <li key={l.id}>
                <Link href={`/team/settings/test-chat?org=${l.id}`} className={l.id === org ? buttonPrimary : buttonSecondary}>{l.name}</Link>
              </li>
            ))}
          </ul>
        )}
        {/* Make a pretend lead company to chat for. */}
        <form action={testLeadCreate} className="mt-4 flex flex-wrap items-end gap-3 border-t border-hair pt-4">
          <Field label={t("newLeadName")} className="w-72">
            <input name="name" maxLength={120} placeholder={t("newLeadPlaceholder")} className={input} />
          </Field>
          <button type="submit" className={buttonSecondary}>{t("newLead")}</button>
        </form>
      </Panel>

      {org && (
        <Panel title={t("chatTitle")} className="mt-4">
          <p className="mb-3 text-xs text-ink-3">{t("chatIntro")}</p>
          {/* The chat window: a fixed height, the messages scroll in the middle and
              the message box stays at the bottom. The whole window is the form,
              so the message area can tell when a message is being sent. */}
          <form action={testChatSend} className="flex h-[36rem] max-h-[75dvh] w-full flex-col overflow-hidden rounded-xl border border-hair bg-surface-2">
            <input type="hidden" name="org" value={org} />
            <input type="hidden" name="session" value={session} />
            <div className="flex items-center justify-between gap-3 border-b border-hair px-4 py-2.5">
              <p className="text-sm font-medium">{t("chat")}</p>
              {session && <Link href={`/team/settings/test-chat?org=${org}`} className={buttonSecondary}>{t("newChat")}</Link>}
            </div>
            <TestChatScroll label={t("messages")} count={lines.length}>
              {lines.length === 0 ? <Empty>{t("noLines")}</Empty> : (
                <ol className="flex flex-col gap-2">
                  {lines.map((l, i) => (
                    <li key={i} data-latest={i === lines.length - 1 ? "" : undefined} className={`max-w-[80%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm ${l.role === "user" ? "self-end bg-blue/10" : "self-start bg-ink/5"}`}>
                      <span className="block text-xs text-ink-3">{l.role === "user" ? t("client") : t("chat")}</span>
                      {l.text}
                      {l.plan && <YourPlan plan={l.plan} t={t} />}
                    </li>
                  ))}
                </ol>
              )}
              {times?.length === 0 && !chat?.data?.contact_requested_at && (
                <fieldset className="rounded-lg border border-hair bg-surface p-3 text-sm">
                  <legend className="px-1 font-medium">{t("contact.title")}</legend>
                  <p className="text-ink-3">{t("contact.intro")}</p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    <Field label={t("contact.name")}><input name="name" maxLength={100} autoComplete="name" className={input} /></Field>
                    <Field label={t("contact.email")}><input name="email" maxLength={254} inputMode="email" autoComplete="email" className={input} /></Field>
                    <Field label={t("contact.phone")}><input name="phone" maxLength={30} inputMode="tel" autoComplete="tel" className={input} /></Field>
                  </div>
                  {/* formNoValidate: the empty message box must not stop this form. */}
                  <button type="submit" formAction={testChatContact} formNoValidate className={`${buttonSecondary} mt-3`}>{t("contact.send")}</button>
                </fieldset>
              )}
              {times && times.length > 0 && (
                <PlanReviewTimes times={times} inputClass={input} buttonClass={buttonSecondary} labels={{
                  title: t("review.title"), intro: t("review.intro"), name: t("review.name"), email: t("review.email"),
                  pick: t("review.pick"), zone: t("review.zone"), more: t("review.more"), none: t("review.none"),
                }} />
              )}
              {/* The client's message and a typing bubble while the AI answers. */}
              <TestChatSending clientLabel={t("client")} chatLabel={t("chat")} typingLabel={t("typing")} />
            </TestChatScroll>
            <div className="flex items-end gap-3 border-t border-hair p-3">
              <Field label={t("message")} className="min-w-0 flex-1">
                <TestChatMessageBox className={`${input} resize-none`} />
              </Field>
              <TestChatSendButton label={t("send")} className={buttonPrimary} />
            </div>
          </form>
          {session && (
            <div className="mt-4 border-t border-hair pt-4 text-sm">
              <p>{t("recommends")} {recs.length ? recs.join(", ") : t("nothingYet")}</p>
              <p className="mt-1">
                {draft
                  ? <Link href={`/team/quotes/${draft.id}`} className="text-blue hover:underline">{t("draftMade", { number: `MD-${draft.proposal_number}` })}</Link>
                  : t("noDraft")}
              </p>
            </div>
          )}
        </Panel>
      )}
    </>
  );
}

// "Your plan": what the client liked, what each part does for them, and what
// the team will verify. Only a service with a listed price shows one.
function YourPlan({ plan, t }: { plan: PlanCard; t: Awaited<ReturnType<typeof getTranslations<"teamSettings.testChat">>> }) {
  return (
    <section aria-label={t("plan.title")} className="mt-3 whitespace-normal rounded-lg border border-hair bg-surface p-3">
      <h3 className="font-medium">{t("plan.title")}</h3>
      {plan.items.map((item) => (
        <div key={item.offer} className="mt-3">
          <p className="flex flex-wrap justify-between gap-x-3">
            <span className="font-medium">{item.name}</span>
            <span className="text-ink-3">{item.listedPriceCents === undefined ? t("plan.quoted") : money(item.listedPriceCents)}</span>
          </p>
          <ul className="mt-1 list-disc pl-5">
            {item.does.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>
      ))}
      <p className="mt-3 border-t border-hair pt-3">{t("plan.verify")}</p>
      {plan.verify.length > 0 && (
        <ul className="mt-1 list-disc pl-5 text-ink-2">
          {plan.verify.map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
    </section>
  );
}
