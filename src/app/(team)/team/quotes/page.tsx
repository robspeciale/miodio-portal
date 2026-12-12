// Quotes (/team/quotes): every quote of the companies this person reaches,
// newest first, and the "New quote" form. Managers see their assigned
// companies only (the database decides); admins and superadmins see all.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listQuoteOrgs, listTeamQuotes } from "@/lib/agreements/queries";
import { readNotices } from "@/lib/agreements/notices";
import { createQuote } from "@/lib/agreements/team-actions";
import { formatCents } from "@/lib/agreements/merge";
import { Empty, Field, PageHeader, Panel, buttonPrimary, input } from "@/components/team/parts";
import { StatusPill } from "@/components/agreements/parts";
import { AgreementNotices } from "@/components/agreements/notices";

export default async function QuotesPage({ searchParams }: PageProps<"/team/quotes">) {
  await guardPage("/team/quotes");
  const notices = readNotices(await searchParams);
  const t = await getTranslations("agreements.team");
  const format = await getFormatter();
  const [quotes, orgs] = await Promise.all([listTeamQuotes(), listQuoteOrgs()]);
  const waiting = quotes.filter((q) => q.status === "ai_draft" || q.status === "draft").length;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("quotesTitle")} summary={t("quotesSummary", { count: waiting })} />
      <AgreementNotices {...notices} />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Panel>
          {quotes.length === 0 ? <Empty>{t("noQuotes")}</Empty> : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                  <th className="pr-4 pb-3 font-normal">{t("columns.quote")}</th>
                  <th className="pr-4 pb-3 font-normal">{t("columns.company")}</th>
                  <th className="pr-4 pb-3 font-normal">{t("columns.status")}</th>
                  <th className="pr-4 pb-3 text-right font-normal">{t("columns.total")}</th>
                  <th className="pb-3 text-right font-normal">{t("columns.created")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hair">
                {quotes.map((q) => (
                  <tr key={q.id}>
                    <td className="py-3 pr-4"><Link href={`/team/quotes/${q.id}`} className="font-medium hover:text-blue">{q.title}</Link></td>
                    <td className="py-3 pr-4 text-ink-2">{q.organizations?.name}</td>
                    <td className="py-3 pr-4"><StatusPill status={q.status} /></td>
                    <td className="py-3 pr-4 text-right font-mono">{formatCents(Number(q.total_cents))}</td>
                    <td className="py-3 text-right text-ink-3">{format.dateTime(new Date(q.created_at), { dateStyle: "medium" })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title={t("newQuote")}>
          <form action={createQuote} className="flex flex-col gap-3">
            <Field label={t("company")}>
              <select name="org" required className={input}>
                {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </Field>
            <Field label={t("quoteTitle")}>
              <input name="title" required maxLength={200} className={input} />
            </Field>
            <button type="submit" className={buttonPrimary}>{t("create")}</button>
          </form>
        </Panel>
      </div>
    </>
  );
}
