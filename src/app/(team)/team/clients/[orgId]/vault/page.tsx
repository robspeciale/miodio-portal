// A client's saved logins, for the team (/team/clients/<company id>/vault).
//
// What it shows:
//   * each saved login's LABELS only (name, kind, a masked username hint,
//     when it was last replaced and last opened). No secret ever reaches
//     this page: a secret is only opened by the Reveal button, once;
//   * the Reveal button (src/components/vault/reveal-button.tsx), only for
//     people with vault.reveal for this client (the client's assigned
//     managers, admins and superadmins). It asks for a reason, and needs a
//     code from the authenticator app entered in the last 5 minutes; when
//     the code is older, it links to the code page, which comes straight
//     back here;
//   * the access log: every add, replace, opening and delete, with who,
//     when and why (people with vault.view_log).
// The database checks every one of these again (row-level security and
// public.vault_reveal), whatever this page shows.
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/team/queries";
import { stamp } from "@/lib/team/format";
import { getVaultOrg, lastOpens, listVaultItems, teamAccessLog } from "@/lib/vault/queries";
import { RevealButton } from "@/components/vault/reveal-button";
import { Empty, PageHeader, Panel, Pill } from "@/components/team/parts";
import { KeyIcon } from "@/components/files/icons";
import { BackIcon } from "@/components/client/icons";

export default async function TeamVaultPage({ params }: PageProps<"/team/clients/[orgId]/vault">) {
  const { orgId } = await params;
  const here = `/team/clients/${orgId}/vault`;
  await guardPage(here);
  if (!isUuid(orgId)) notFound();
  const org = await getVaultOrg(orgId);
  if (!org) notFound();

  const [items, mayReveal, mayViewLog] = await Promise.all([
    listVaultItems(orgId), can("vault.reveal", orgId), can("vault.view_log", orgId),
  ]);
  const [opens, log] = mayViewLog ? await Promise.all([lastOpens(orgId), teamAccessLog(orgId)]) : [new Map(), []];

  const t = await getTranslations("vault.team");
  const types = await getTranslations("vault.form.types");
  const format = await getFormatter();
  const strong = (chunks: ReactNode) => <strong className="font-medium text-ink">{chunks}</strong>;

  return (
    <>
      <Link href={`/team/clients/${orgId}`} className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
        <BackIcon />
        {t("back")}
      </Link>
      <div className="mt-4">
        <PageHeader eyebrow={`${org.name} · ${t("eyebrow")}`} title={t("title")} summary={t("intro")}
          right={<Pill tone="ice">{t("sealed", { count: items.length })}</Pill>} />
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <Panel>
          {!mayReveal && items.length > 0 && <p className="mb-4 text-sm text-ink-3">{t("noReveal")}</p>}
          {items.length === 0 ? <Empty>{t("none")}</Empty> : (
            <ul className="flex flex-col divide-y divide-hair">
              {items.map((item) => {
                const opened = opens.get(item.id);
                return (
                  <li key={item.id} data-testid="team-vault-item" className="flex items-start gap-4 py-4 first:pt-0 last:pb-0">
                    <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl border border-hair bg-surface-2 text-ink-2">
                      <KeyIcon />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{item.system_name}</p>
                      <p className="truncate text-sm text-ink-3">
                        {types(item.type)}{item.username_hint ? ` · ${item.username_hint}` : ""}
                      </p>
                      <p className="text-sm text-ink-3">{t("lastReplaced", { date: stamp(format, item.last_replaced_at) })}</p>
                      {item.delete_on && <p className="text-sm text-amber">{t("deleteOn", { date: stamp(format, item.delete_on) })}</p>}
                      {mayViewLog && (
                        <p className="text-sm text-ink-3">
                          {opened
                            ? t.rich("opened", { name: opened.actor_name ?? t("someone"), date: stamp(format, opened.at), strong })
                            : t("neverOpened")}
                          {opened?.reason && <> · {t("reason", { reason: opened.reason })}</>}
                        </p>
                      )}
                      {/* Reveal: asks for a reason, then shows the login for 30 seconds. */}
                      {mayReveal && (
                        <div className="mt-3 max-w-lg">
                          <RevealButton itemId={item.id} systemName={item.system_name} returnTo={here} />
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        {mayViewLog && (
          <Panel title={t("log.title")}>
            <p className="-mt-2 mb-4 text-sm text-ink-2">{t("log.intro")}</p>
            {log.length === 0 ? <Empty>{t("log.none")}</Empty> : (
              <ul data-testid="team-access-log" className="flex flex-col divide-y divide-hair">
                {log.map((entry, i) => (
                  <li key={`${entry.at}-${i}`} className="flex flex-col gap-0.5 py-2.5 text-sm first:pt-0 last:pb-0">
                    <p className="text-ink-2">
                      {entry.action === "expired"
                        ? t("log.expired", { system: entry.system })
                        : t.rich("log.entry", { name: entry.name ?? t("someone"), action: entry.action, system: entry.system, strong })}
                      {entry.action !== "expired" && (
                        <span className="ml-2 font-mono text-[10px] uppercase tracking-[0.15em] text-ink-3">
                          {entry.isStaff ? t("log.team") : t("log.client")}
                        </span>
                      )}
                    </p>
                    <p className="text-ink-3">
                      {stamp(format, entry.at)}
                      {entry.reason && <> · {t("reason", { reason: entry.reason })}</>}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}
      </div>
    </>
  );
}
