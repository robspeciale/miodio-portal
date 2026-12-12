// Contract templates (/team/templates, content.manage): every agreement's
// versions, newest first, and a form to start a new agreement. A version in
// use is never edited: changes are saved as a new version, which becomes
// the one in use when activated (the older one retires and stays, because
// signed agreements point at it).
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { listTemplates } from "@/lib/agreements/queries";
import { readNotices } from "@/lib/agreements/notices";
import { createTemplateVersion } from "@/lib/agreements/team-actions";
import { MERGE_FIELDS } from "@/lib/agreements/merge";
import { Empty, Field, PageHeader, Panel, buttonPrimary, input } from "@/components/team/parts";
import { AgreementNotices } from "@/components/agreements/notices";

const STATUS_TONE = { active: "text-mint", draft: "text-amber", retired: "text-ink-3" } as const;

export default async function TemplatesPage({ searchParams }: PageProps<"/team/templates">) {
  await guardPage("/team/templates");
  const notices = readNotices(await searchParams);
  const t = await getTranslations("agreements.templates");
  if (!(await can("content.manage"))) {
    return <Panel><Empty>{t("notAllowed")}</Empty></Panel>;
  }
  const templates = await listTemplates();

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary")} />
      <AgreementNotices {...notices} />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Panel>
          {templates.length === 0 ? <Empty>{t("none")}</Empty> : (
            <ul className="flex flex-col divide-y divide-hair text-sm">
              {templates.map((tpl) => (
                <li key={tpl.id} className="flex flex-wrap items-center gap-3 py-3">
                  <Link href={`/team/templates/${tpl.id}`} className="font-medium hover:text-blue">{tpl.title}</Link>
                  <span className="font-mono text-xs text-ink-3">{tpl.key} · v{tpl.version}</span>
                  <span className={`ml-auto text-xs ${STATUS_TONE[tpl.status]}`}>{t(`status.${tpl.status}`)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <div className="flex flex-col gap-5">
          <Panel title={t("newAgreement")}>
            <form action={createTemplateVersion} className="flex flex-col gap-3">
              <Field label={t("key")}><input name="key" required pattern="[a-z][a-z0-9_]{1,59}" className={input} /></Field>
              <Field label={t("titleLabel")}><input name="title" required maxLength={200} className={input} /></Field>
              <Field label={t("body")}><textarea name="body" required rows={8} className={`${input} resize-y font-mono`} /></Field>
              <button type="submit" className={buttonPrimary}>{t("create")}</button>
            </form>
          </Panel>
          <Panel title={t("fields")}>
            <ul className="flex flex-col gap-1 text-xs">
              {Object.entries(MERGE_FIELDS).map(([name, meaning]) => (
                <li key={name}><code className="font-mono text-ice">{`{{${name}}}`}</code> <span className="text-ink-3">{meaning}</span></li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </>
  );
}
