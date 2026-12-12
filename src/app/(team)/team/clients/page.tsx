// Clients (/team/clients): every client company the person may open, with
// its managers, unfinished projects and approvals waiting. Admins and
// superadmins also get the "New client" form (a company plus its first
// Owner invitation). Managers see only the clients assigned to them.
import Link from "next/link";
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

      <div className={mayCreate ? "grid grid-cols-[minmax(0,1fr)_380px] items-start gap-5" : ""}>
        <Panel>
          {clients.length === 0 ? <Empty>{t("none")}</Empty> : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                  <th className="pr-4 pb-3 font-normal">{t("columns.company")}</th>
                  <th className="pr-4 pb-3 font-normal">{t("columns.status")}</th>
                  <th className="pr-4 pb-3 font-normal">{t("columns.managers")}</th>
                  <th className="pr-4 pb-3 text-right font-normal">{t("columns.projects")}</th>
                  <th className="pr-4 pb-3 text-right font-normal">{t("columns.approvals")}</th>
                  <th className="pb-3 text-right font-normal">{t("columns.since")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hair">
                {clients.map((c) => (
                  <tr key={c.id}>
                    <td className="py-3 pr-4">
                      <Link href={`/team/clients/${c.id}`} className="font-medium hover:text-blue">{c.name}</Link>
                    </td>
                    <td className="py-3 pr-4">
                      <Pill tone={c.status === "client" ? "blue" : "neutral"}>{t(`status.${c.status}`)}</Pill>
                    </td>
                    <td className="py-3 pr-4 text-ink-2">{c.managers.join(", ") || t("noManager")}</td>
                    <td className="py-3 pr-4 text-right font-mono">{c.activeProjects}</td>
                    <td className={`py-3 pr-4 text-right font-mono ${c.approvalsWaiting > 0 ? "text-amber" : ""}`}>{c.approvalsWaiting}</td>
                    <td className="py-3 text-right font-mono text-xs text-ink-3">{shortDate(format, c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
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
