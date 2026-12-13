// Quotes (/team/quotes): every quote of the companies this person reaches,
// newest first, and the "New quote" form. Managers see their assigned
// companies only (the database decides); admins and superadmins see all.
import Link from "next/link";
import { DataTable } from "@/components/team/data-table";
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
            <DataTable caption={t("quotesTitle")} testId="quotes-table"
              columns={[
                { label: t("columns.quote") },
                { label: t("columns.company"), cellClass: "py-3 text-ink-2" },
                { label: t("columns.status") },
                { label: t("columns.total"), align: "right", cellClass: "py-3 font-mono" },
                { label: t("columns.created"), align: "right", cellClass: "py-3 text-ink-3" },
              ]}
              rows={quotes.map((q) => ({
                key: q.id,
                sort: [q.title, q.organizations?.name ?? null, q.status, Number(q.total_cents), q.created_at],
                cells: [
                  <Link key="t" href={`/team/quotes/${q.id}`} className="font-medium hover:text-blue">{q.title}</Link>,
                  q.organizations?.name,
                  <StatusPill key="s" status={q.status} />,
                  formatCents(Number(q.total_cents)),
                  format.dateTime(new Date(q.created_at), { dateStyle: "medium" }),
                ],
              }))}
            />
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
