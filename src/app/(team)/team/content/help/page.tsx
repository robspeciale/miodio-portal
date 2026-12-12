// Content > Help (/team/content/help, content.manage): every help page,
// drafts included, with its audience, language and status, and a form to
// start a new page. A page opens in the editor at /team/content/help/<id>.
// "Starter" marks the pages the portal shipped with: the team should read
// and correct them (saving a page clears the mark).
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { locales } from "@/i18n/request";
import { listAllHelp } from "@/lib/help/queries";
import { readNotices } from "@/lib/help/notices";
import { createHelpArticle } from "@/lib/help/actions";
import { ContentTabs } from "@/components/toolkit/content-parts";
import { Empty, Field, PageHeader, Panel, Pill, buttonPrimary, input } from "@/components/team/parts";
import { HelpNotices } from "@/components/help/notices";

export default async function TeamHelpPage({ searchParams }: PageProps<"/team/content/help">) {
  await guardPage("/team/content/help");
  const notices = readNotices(await searchParams);
  const t = await getTranslations("help.team");
  if (!(await can("content.manage"))) return <Panel><Empty>{t("notAllowed")}</Empty></Panel>;
  const articles = await listAllHelp();

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary")} />
      {/* The Toolkit / Newsletter / Help tabs shared by Team > Content. */}
      <ContentTabs open="help" />
      <HelpNotices {...notices} />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Panel>
          {articles.length === 0 ? <Empty>{t("none")}</Empty> : (
            <ul className="flex flex-col divide-y divide-hair text-sm">
              {articles.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
                  <Link href={`/team/content/help/${a.id}`} className="font-medium hover:text-blue">{a.title}</Link>
                  <span className="font-mono text-xs text-ink-3">{a.slug} · {a.language}</span>
                  <span className="ml-auto flex flex-wrap items-center gap-2">
                    {a.starter && <Pill tone="amber">{t("starter")}</Pill>}
                    <Pill tone="ice">{t(`audienceName.${a.audience}`)}</Pill>
                    <Pill tone={a.published ? "blue" : "neutral"}>{a.published ? t("published") : t("draft")}</Pill>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title={t("newPage")}>
          <form action={createHelpArticle} className="flex flex-col gap-3">
            <Field label={t("titleLabel")}><input name="title" required maxLength={200} className={input} /></Field>
            <Field label={t("slug")}>
              <input name="slug" required maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="how-to-do-something" className={`${input} font-mono`} />
            </Field>
            <Field label={t("audience")}>
              <select name="audience" defaultValue="client" className={input}>
                {(["public", "lead", "client"] as const).map((a) => <option key={a} value={a}>{t(`audienceName.${a}`)}</option>)}
              </select>
            </Field>
            <Field label={t("language")}>
              <select name="language" defaultValue="en" className={input}>
                {locales.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </Field>
            <p className="text-xs text-ink-3">{t("audienceHint")}</p>
            <button type="submit" className={buttonPrimary}>{t("create")}</button>
          </form>
        </Panel>
      </div>
    </>
  );
}
