// Help (/help): the help center for clients and leads. A search box and the
// list of help pages; each opens at /help/<slug>. The AI Assistant answers
// from these same pages (src/lib/assistant/context.ts).
//
// Which pages show is decided by the database (migration
// 20261212108000_help_center.sql): published pages in the reader's
// language, "public" plus "client" pages for clients and "public" plus
// "lead" pages for leads. The search is Postgres full-text search, so
// "paying" also finds "pay", and the best matches come first.
//
// The search box is a plain form (GET ?q=...), so it works without
// JavaScript and a search can be bookmarked or shared.
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { searchHelp } from "@/lib/help/queries";
import { excerpt } from "@/lib/help/markdown";
import { Card } from "@/components/client/parts";
import { ArrowIcon } from "@/components/client/icons";

export default async function HelpPage({ searchParams }: PageProps<"/help">) {
  await guardPage("/help");
  const t = await getTranslations("help.client");
  const raw = (await searchParams).q;
  const query = (Array.isArray(raw) ? raw[0] : raw ?? "").trim().slice(0, 200);
  const articles = await searchHelp(query, await getLocale());

  return (
    <>
      <header className="mb-6 lg:mb-8">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
        <p className="mt-2 text-ink-2">{t("summary")}</p>
      </header>

      <form role="search" action="/help" className="mb-6 flex gap-2">
        <label htmlFor="help-q" className="sr-only">{t("searchLabel")}</label>
        <input id="help-q" name="q" type="search" defaultValue={query} maxLength={200} placeholder={t("searchPlaceholder")}
          className="min-h-11 flex-1 rounded-xl border border-hair bg-surface px-4 text-[15px] placeholder:text-ink-3 focus:border-blue focus:outline-none" />
        <button type="submit" className="min-h-11 rounded-xl bg-blue px-5 text-sm font-medium text-white hover:opacity-90">
          {t("search")}
        </button>
      </form>

      <Card title={query ? t("resultsFor", { query }) : t("allPages")}>
        {articles.length === 0 ? (
          <p className="text-ink-2">{query ? t("noResults") : t("none")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-hair">
            {articles.map((a) => (
              <li key={a.slug}>
                <Link href={`/help/${a.slug}`} className="group flex items-start gap-3 py-4">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium group-hover:text-blue">{a.title}</span>
                    <span className="mt-1 block text-sm text-ink-3">{excerpt(a.body)}</span>
                  </span>
                  <span className="mt-1 text-ink-3 group-hover:text-blue"><ArrowIcon /></span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="mt-5 text-sm text-ink-3">
        {t.rich("stillStuck", { link: (words) => <Link href="/messages" className="text-blue hover:underline">{words}</Link> })}
      </p>
    </>
  );
}
