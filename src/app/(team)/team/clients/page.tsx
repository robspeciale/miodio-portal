// Clients (/team/clients): every client company the person may open, with
// its managers, unfinished projects and approvals waiting. Admins and
// superadmins also get the "New client" form (a company plus its first
// Owner invitation). Managers see only the clients assigned to them.
import Link from "next/link";
import { DataTable } from "@/components/team/data-table";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getStaff, listClients } from "@/lib/team/queries";
import { readNotices } from "@/lib/team/notices";
import { createClientCompany } from "@/lib/team/actions";
import { shortDate } from "@/lib/client/format";
import { Empty, Field, Notices, PageHeader, Panel, Pill, buttonPrimary, input } from "@/components/team/parts";

export default async function ClientsPage({ searchParams }: PageProps<"/team/clients">) {
  await guardPage("/team/clients");
  const notices = readNotices(await searchParams);
  const t = await getTranslations("team.clients");
  const format = await getFormatter();
  const [clients, staff, mayCreate] = await Promise.all([listClients(), getStaff(), can("clients.manage")]);
  const current = clients.filter((c) => c.status === "client").length;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary", { count: current })} />
      <Notices {...notices} />

      <div className={mayCreate ? "grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]" : ""}>
        <Panel>
          {clients.length === 0 ? <Empty>{t("none")}</Empty> : (
            <DataTable caption={t("title")} testId="clients-table" initialSort={{ col: 0, dir: "asc" }}
              columns={[
                { label: t("columns.company") },
                { label: t("columns.status") },
                { label: t("columns.managers"), cellClass: "py-3 text-ink-2" },
                { label: t("columns.projects"), align: "right", cellClass: "py-3 font-mono" },
                { label: t("columns.approvals"), align: "right", cellClass: "py-3 font-mono" },
                { label: t("columns.since"), align: "right", cellClass: "py-3 font-mono text-xs text-ink-3" },
              ]}
              rows={clients.map((c) => ({
                key: c.id,
                sort: [c.name, t(`status.${c.status}`), c.managers.join(", ") || null, c.activeProjects, c.approvalsWaiting, c.createdAt],
                text: `${c.name} ${t(`status.${c.status}`)} ${c.managers.join(" ")}`,
                cells: [
                  <Link key="n" href={`/team/clients/${c.id}`} className="font-medium hover:text-blue">{c.name}</Link>,
                  <Pill key="s" tone={c.status === "client" ? "blue" : "neutral"}>{t(`status.${c.status}`)}</Pill>,
                  c.managers.join(", ") || t("noManager"),
                  c.activeProjects,
                  <span key="a" className={c.approvalsWaiting > 0 ? "text-amber" : ""}>{c.approvalsWaiting}</span>,
                  shortDate(format, c.createdAt),
                ],
              }))}
            />
          )}
        </Panel>

        {mayCreate && (
          <Panel id="new-client" title={t("new.title")}>
            <form action={createClientCompany} className="flex flex-col gap-3">
              <Field label={t("new.name")}>
                <input name="name" required maxLength={200} className={input} />
              </Field>
              <Field label={t("new.ownerEmail")}>
                <input name="owner_email" type="email" required maxLength={254} className={input} />
              </Field>
              <Field label={t("new.ownerName")}>
                <input name="owner_name" maxLength={120} className={input} />
              </Field>
              <Field label={t("new.manager")}>
                <select name="manager" className={input} defaultValue="">
                  <option value="">{t("new.noManager")}</option>
                  {staff.filter((s) => s.active).map((s) => (
                    <option key={s.userId} value={s.userId}>{t("new.staffOption", { name: s.name, role: s.role })}</option>
                  ))}
                </select>
              </Field>
              <p className="text-xs text-ink-3">{t("new.hint")}</p>
              <div>
                <button type="submit" className={buttonPrimary}>{t("new.submit")}</button>
              </div>
            </form>
          </Panel>
        )}
      </div>
    </>
  );
}
