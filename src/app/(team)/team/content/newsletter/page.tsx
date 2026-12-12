// Team > Content > Newsletter (/team/content/newsletter, content.manage).
//
//   * Contacts: how many are subscribed, unsubscribed, bounced or
//     complained, and the newest contacts (with "Mark unsubscribed" for
//     someone who asked by email).
//   * Write: a subject and a plain-text body with a little markdown, saved
//     as a draft. ?issue=<id> opens a draft for editing and shows its preview.
//   * Newsletters: drafts (preview, delete, send) and what was sent, with counts.
//   * Settings: sender, reply-to and MioDio's mailing address (admins).
//     Sending is blocked until the mailing address is filled in.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/approvals/queries";
import { getSettings, listIssues, recentSubscribers, STATUSES, subscriberCounts, type IssueRow } from "@/lib/newsletter/queries";
import { deleteDraft, markUnsubscribed, saveDraft, saveSettings, sendIssue } from "@/lib/newsletter/actions";
import { markdownToHtml, markdownToText } from "@/lib/newsletter/render";
import { readNotices } from "@/lib/toolkit/notices";
import { Empty, Field, PageHeader, Panel, Pill, buttonDanger, buttonPrimary, buttonSecondary, input, type Tone } from "@/components/team/parts";
import { ContentNotices, ContentTabs } from "@/components/toolkit/content-parts";

const ISSUE_TONE: Record<IssueRow["status"], Tone> = { draft: "amber", sending: "blue", sent: "blue", failed: "red" };

// How the email reads: the subject, the body as the email's HTML (escaped
// by markdownToHtml, so it is safe to place here), and the footer every
// email gets. The portal's security policy hides the email's own inline
// styles, so spacing here is the portal's; the plain-text copy is exact.
async function Preview({ issue, mailingAddress }: { issue: IssueRow; mailingAddress: string }) {
  const t = await getTranslations("newsletter.team");
  const te = await getTranslations("newsletter.email");
  return (
    <Panel title={`${t("preview")}: ${issue.subject}`}>
      <p className="mb-3 text-xs text-ink-3">{t("previewHelp")}</p>
      <div className="rounded-xl border border-hair bg-surface-2 p-5 text-sm leading-relaxed [&_a]:text-blue [&_a]:underline [&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:font-semibold [&_p]:mb-3 [&_ul]:mb-3 [&_ul]:list-disc [&_ul]:pl-5">
        <p className="mb-3 font-semibold">{te("brand")}</p>
        <h3 className="mb-3 text-lg font-semibold">{issue.subject}</h3>
        <div dangerouslySetInnerHTML={{ __html: markdownToHtml(issue.body) }} />
        <hr className="my-4 border-hair" />
        <p className="text-xs text-ink-3">{te("why")} <span className="text-blue underline">{te("unsubscribe")}</span> {te("previewLink")}</p>
        <p className="mt-1 whitespace-pre-line text-xs text-ink-3">{mailingAddress || "—"}</p>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm text-blue">{t("plainText")}</summary>
        <pre className="mt-2 whitespace-pre-wrap rounded-xl border border-hair bg-surface-2 p-4 font-mono text-xs">{markdownToText(issue.body)}</pre>
      </details>
    </Panel>
  );
}

export default async function NewsletterPage({ searchParams }: PageProps<"/team/content/newsletter">) {
  await guardPage("/team/content/newsletter");
  const params = await searchParams;
  const notices = readNotices(params);
  const t = await getTranslations("newsletter.team");
  const tc = await getTranslations("toolkit.content");
  const format = await getFormatter();
  if (!(await can("content.manage"))) return <Panel><Empty>{tc("notAllowed")}</Empty></Panel>;

  const [counts, contacts, issues, settings, canSettings] = await Promise.all([
    subscriberCounts(), recentSubscribers(), listIssues(), getSettings(), can("settings.manage"),
  ]);
  const wanted = typeof params.issue === "string" && isUuid(params.issue) ? params.issue : null;
  const selected = issues.find((i) => i.id === wanted) ?? null;
  const editing = selected?.status === "draft" ? selected : null;
  const when = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });

  return (
    <>
      <PageHeader eyebrow={tc("eyebrow")} title={t("title")} summary={t("summary")} />
      <ContentTabs open="newsletter" />
      <ContentNotices {...notices} />
      {!settings.mailing_address && <p role="alert" className="mb-5 rounded-xl border border-amber/40 bg-amber/10 px-4 py-2.5 text-sm">{t("noAddress")}</p>}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex flex-col gap-5">
          <Panel title={t("counts")}>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {STATUSES.map((s) => (
                <div key={s} className="rounded-xl border border-hair bg-surface-2 p-3">
                  <dt className="text-xs text-ink-3">{t(`status.${s}`)}</dt>
                  <dd data-testid={`count-${s}`} className="mt-1 font-display text-2xl font-semibold">{counts[s]}</dd>
                </div>
              ))}
            </dl>
          </Panel>

          {selected && <Preview issue={selected} mailingAddress={settings.mailing_address} />}

          <Panel title={t("issues")}>
            {issues.length === 0 ? <Empty>{t("noIssues")}</Empty> : (
              <ul className="flex flex-col divide-y divide-hair text-sm">
                {issues.map((issue) => (
                  <li key={issue.id} className="flex flex-col gap-2 py-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <Link href={`/team/content/newsletter?issue=${issue.id}`} className="font-medium hover:text-blue">{issue.subject}</Link>
                      <Pill tone={ISSUE_TONE[issue.status]}>{t(`issueStatus.${issue.status}`)}</Pill>
                      <span className="ml-auto text-xs text-ink-3">{when(issue.sent_at ?? issue.updated_at)}</span>
                    </div>
                    {issue.recipient_count !== null && (
                      <p className="text-xs text-ink-2">{t("sentCounts", { sent: issue.sent_count ?? 0, recipients: issue.recipient_count })}</p>
                    )}
                    {issue.status === "draft" && (
                      <div className="flex flex-wrap items-end gap-3">
                        <form action={sendIssue} className="flex flex-wrap items-end gap-2">
                          <input type="hidden" name="id" value={issue.id} />
                          <Field label={t("sendConfirm")}><input name="confirm" required pattern="SEND" autoComplete="off" className={`${input} w-28`} /></Field>
                          <button type="submit" className={buttonPrimary} disabled={!settings.mailing_address || counts.subscribed === 0}>
                            {t("send", { count: counts.subscribed })}
                          </button>
                        </form>
                        <form action={deleteDraft}>
                          <input type="hidden" name="id" value={issue.id} />
                          <button type="submit" className={buttonDanger}>{t("delete")}</button>
                        </form>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title={t("recent")}>
            {contacts.length === 0 ? <Empty>{t("noContacts")}</Empty> : (
              <ul className="flex flex-col divide-y divide-hair text-sm">
                {contacts.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-3 py-2">
                    <span className="font-mono text-xs">{c.email}</span>
                    <span className="text-xs text-ink-3">{c.source}</span>
                    <span className="text-xs text-ink-3">{when(c.created_at)}</span>
                    <span className="ml-auto text-xs">{t(`status.${c.status}`)}</span>
                    {c.status === "subscribed" && (
                      <form action={markUnsubscribed}>
                        <input type="hidden" name="id" value={c.id} />
                        <button type="submit" className={buttonSecondary}>{t("markUnsubscribed")}</button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="flex flex-col gap-5">
          <Panel title={editing ? t("editDraft") : t("compose")}
            action={editing ? { href: "/team/content/newsletter", label: t("newDraft") } : undefined}>
            {/* key: a fresh form when switching drafts, so the boxes show the right text. */}
            <form key={editing?.id ?? "new"} action={saveDraft} className="flex flex-col gap-3">
              {editing && <input type="hidden" name="id" value={editing.id} />}
              <Field label={t("subject")}><input name="subject" required maxLength={200} defaultValue={editing?.subject} className={input} /></Field>
              <Field label={t("body")}><textarea name="body" required rows={14} maxLength={50000} defaultValue={editing?.body} className={`${input} resize-y font-mono`} /></Field>
              <p className="text-xs text-ink-3">{t("bodyHelp")}</p>
              <button type="submit" className={buttonPrimary}>{t("saveDraft")}</button>
            </form>
          </Panel>

          <Panel title={t("settings")}>
            <p className="mb-3 text-xs text-ink-3">{t("settingsHelp")}</p>
            <form action={saveSettings} className="flex flex-col gap-3">
              <fieldset disabled={!canSettings} className="flex flex-col gap-3">
                <Field label={t("fromAddress")}><input name="from_address" required maxLength={200} defaultValue={settings.from_address} className={input} /></Field>
                <Field label={t("replyTo")}><input name="reply_to" type="email" maxLength={254} defaultValue={settings.reply_to} className={input} /></Field>
                <Field label={t("mailingAddress")}><textarea name="mailing_address" required rows={3} minLength={10} maxLength={300} defaultValue={settings.mailing_address} className={`${input} resize-y`} /></Field>
                <button type="submit" className={buttonPrimary}>{t("saveSettings")}</button>
              </fieldset>
            </form>
          </Panel>
        </div>
      </div>
    </>
  );
}
