// One help page (/help/<slug>): its title, its text (Markdown, drawn safely
// by src/components/help/markdown.tsx) and when it was last updated.
// A page the reader may not see (a draft, another audience, no such page)
// shows the same "not found" note, so nothing is given away.
import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getHelpArticle } from "@/lib/help/queries";
import { Card } from "@/components/client/parts";
import { BackIcon } from "@/components/client/icons";
import { Markdown } from "@/components/help/markdown";

export default async function HelpArticlePage({ params }: PageProps<"/help/[slug]">) {
  const { slug } = await params;
  await guardPage(`/help/${slug}`);
  const t = await getTranslations("help.client");
  const format = await getFormatter();
  const article = await getHelpArticle(slug, await getLocale());

  const back = (
    <Link href="/help" className="mb-5 inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
      <BackIcon />{t("back")}
    </Link>
  );
  if (!article) return <>{back}<Card><p className="text-ink-2">{t("notFound")}</p></Card></>;

  return (
    <>
      {back}
      <article>
        <header className="mb-6">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("eyebrow")}</p>
          <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">{article.title}</h1>
          <p className="mt-2 text-sm text-ink-3">
            {t("updated", { date: format.dateTime(new Date(article.updated_at), { dateStyle: "medium" }) })}
          </p>
        </header>
        <Card><Markdown source={article.body} /></Card>
      </article>
    </>
  );
}
