// One contract template version (/team/templates/<id>, content.manage).
//   * A draft: edit its title and wording, put it in use, or delete it.
//   * In use or retired: read only; "Save as a new version" copies the
//     edited wording into a new draft of the same agreement.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getTemplate } from "@/lib/agreements/queries";
import { readNotices } from "@/lib/agreements/notices";
import { activateTemplate, createTemplateVersion, deleteTemplateDraft, saveTemplateDraft } from "@/lib/agreements/team-actions";
import { Empty, Field, PageHeader, Panel, buttonDanger, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { AgreementNotices } from "@/components/agreements/notices";

export default async function TemplatePage({ params, searchParams }: PageProps<"/team/templates/[id]">) {
  const { id } = await params;
  await guardPage(`/team/templates/${id}`);
  const notices = readNotices(await searchParams);
  const t = await getTranslations("agreements.templates");
  const template = (await can("content.manage")) ? await getTemplate(id) : null;
  if (!template) return <Panel><Empty>{t("notFound")}</Empty></Panel>;
  const draft = template.status === "draft";

  return (
    <>
      <PageHeader eyebrow={`${template.key} · v${template.version}`} title={template.title} summary={t(`status.${template.status}`)} />
      <AgreementNotices {...notices} />
      <Panel>
        {/* A draft saves in place; a version in use saves as a new draft version. */}
        <form action={draft ? saveTemplateDraft : createTemplateVersion} className="flex flex-col gap-3">
          <input type="hidden" name="template" value={template.id} />
          <input type="hidden" name="key" value={template.key} />
          <Field label={t("titleLabel")}><input name="title" required maxLength={200} defaultValue={template.title} className={input} /></Field>
          <Field label={t("body")}>
            <textarea name="body" required rows={28} defaultValue={template.body} className={`${input} resize-y font-mono text-xs leading-relaxed`} />
          </Field>
          {!draft && <p className="text-sm text-ink-3">{t("inUseNote")}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={buttonPrimary}>{draft ? t("save") : t("saveAsNew")}</button>
          </div>
        </form>
        {draft && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-hair pt-4">
            <form action={activateTemplate}>
              <input type="hidden" name="template" value={template.id} />
              <button type="submit" className={buttonSecondary}>{t("activate")}</button>
            </form>
            <form action={deleteTemplateDraft}>
              <input type="hidden" name="template" value={template.id} />
              <button type="submit" className={buttonDanger}>{t("delete")}</button>
            </form>
          </div>
        )}
      </Panel>
      <Link href="/team/templates" className="mt-4 inline-block text-sm text-blue hover:underline">{t("back")}</Link>
    </>
  );
}
