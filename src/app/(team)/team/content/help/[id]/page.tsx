// One help page in the editor (/team/content/help/<id>, content.manage):
// edit the title, address name (slug), audience, language and the text in
// Markdown with a live preview; publish or unpublish; or delete the page.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { locales } from "@/i18n/request";
import { getHelpById } from "@/lib/help/queries";
import { readNotices } from "@/lib/help/notices";
import { deleteHelpArticle, saveHelpArticle, setHelpPublished } from "@/lib/help/actions";
import { Empty, PageHeader, Panel, buttonDanger, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { HelpNotices } from "@/components/help/notices";
import { HelpEditor } from "@/components/help/editor";

export default async function TeamHelpEditPage({ params, searchParams }: PageProps<"/team/content/help/[id]">) {
  const { id } = await params;
  await guardPage(`/team/content/help/${id}`);
  const notices = readNotices(await searchParams);
  const t = await getTranslations("help.team");
  const article = (await can("content.manage")) ? await getHelpById(id) : null;
  if (!article) return <Panel><Empty>{t("notFound")}</Empty></Panel>;

  const status = article.published ? t("published") : t("draft");
  return (
    <>
      <PageHeader eyebrow={`${article.slug} · ${article.language} · ${t(`audienceName.${article.audience}`)}`}
        title={article.title} summary={article.starter ? `${status} · ${t("starterNote")}` : status} />
      <HelpNotices {...notices} />
      <Panel>
        <HelpEditor action={saveHelpArticle} article={article} languages={locales}
          styles={{ input, button: buttonPrimary }} />
        <div className="mt-5 flex flex-wrap gap-2 border-t border-hair pt-4">
          <form action={setHelpPublished}>
            <input type="hidden" name="id" value={article.id} />
            <input type="hidden" name="on" value={article.published ? "false" : "true"} />
            <button type="submit" className={buttonSecondary}>{article.published ? t("unpublish") : t("publish")}</button>
          </form>
          <form action={deleteHelpArticle}>
            <input type="hidden" name="id" value={article.id} />
            <button type="submit" className={buttonDanger}>{t("delete")}</button>
          </form>
        </div>
        <p className="mt-3 text-xs text-ink-3">{t("publishNote")}</p>
      </Panel>
      <Link href="/team/content/help" className="mt-4 inline-block text-sm text-blue hover:underline">{t("back")}</Link>
    </>
  );
}
