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
import { testChatSend, testLeadCreate } from "@/lib/bots/test-chat-actions";
import { TestChatSendButton, TestChatSending } from "@/components/bots/test-chat-sending";
import { Empty, Field, PageHeader, Panel, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";

type Line = { role: "user" | "assistant"; text: string };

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
    session ? admin.from("intake_sessions").select("transcript, org_id").eq("id", session).maybeSingle() : null,
    session ? admin.from("live_plans").select("recommendations").eq("intake_session_id", session).maybeSingle() : null,
    session ? admin.from("quotes").select("id, proposal_number").eq("intake_session_id", session).maybeSingle() : null,
  ]);
  const lines = ((chat?.data?.org_id === org ? chat.data.transcript : []) as Line[]) ?? [];
  const recs = ((plan?.data?.recommendations ?? []) as { offer: string }[]).map((r) => r.offer);
  const draft = quote?.data as { id: string; proposal_number: number } | null | undefined;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary")} />
      {error && <p role="alert" className="mb-4 text-sm text-red">{t(`errors.${["notAllowed", "empty", "notLead", "failed", "aiPaused"].includes(error) ? error : "failed"}`)}</p>}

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
          {lines.length === 0 ? <Empty>{t("noLines")}</Empty> : (
            <ol className="mb-4 flex flex-col gap-2">
              {lines.map((l, i) => (
                <li key={i} className={l.role === "user" ? "self-end rounded-lg bg-blue/10 px-3 py-2 text-sm" : "self-start rounded-lg bg-ink/5 px-3 py-2 text-sm"}>
                  <span className="block text-xs text-ink-3">{l.role === "user" ? t("client") : t("chat")}</span>
                  {l.text}
                </li>
              ))}
            </ol>
          )}
          <form action={testChatSend} className="flex flex-col gap-3">
            <input type="hidden" name="org" value={org} />
            <input type="hidden" name="session" value={session} />
            {/* The client's message and a typing bubble while the AI answers. */}
            <TestChatSending clientLabel={t("client")} chatLabel={t("chat")} typingLabel={t("typing")} />
            <Field label={t("message")}>
              <textarea name="message" rows={3} maxLength={2000} required className={`${input} resize-y`} />
            </Field>
            <div className="flex flex-wrap gap-3">
              <TestChatSendButton label={t("send")} className={buttonPrimary} />
              {session && <Link href={`/team/settings/test-chat?org=${org}`} className={buttonSecondary}>{t("newChat")}</Link>}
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
