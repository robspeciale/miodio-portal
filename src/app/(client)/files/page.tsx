// Files and vault (/files, mockup 06-files-vault): the company's files
// grouped by project, with upload, download and delete; and the vault of
// saved logins the team needs, with Add, Replace and Delete. The client's
// Owner also sees who opened their saved logins, and every "view as" visit
// (plan decision Q6).
//
// The database decides what comes back and what each person may do; the
// page only hides buttons a person cannot use. The client frame (menu, tab
// bar) comes from the (client) layout.
import type { ReactNode } from "react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getCurrentOrg } from "@/lib/client/queries";
import { fileSize, shortDate } from "@/lib/client/format";
import { filePermissions, listFileGroups, type AddedBy, type FileItem } from "@/lib/files/queries";
import { accessLog, lastOpens, listVaultItems, listVaultProjects, vaultPermissions, type AccessEntry, type VaultOpen } from "@/lib/vault/queries";
import { Card } from "@/components/client/parts";
import { FileIcon } from "@/components/client/icons";
import { UploadZone, UPLOAD_INPUT_ID } from "@/components/files/upload-zone";
import { DeleteFileButton } from "@/components/files/delete-file-button";
import { DownloadIcon, EyeIcon, FolderIcon, KeyIcon, LockIcon, UploadIcon } from "@/components/files/icons";
import { LoginDialog } from "@/components/vault/login-dialog";
import { DeleteLoginButton } from "@/components/vault/delete-login-button";
import { can } from "@/lib/auth/permissions";
import { listExports } from "@/lib/retention/queries";
import { readRetentionNotices } from "@/lib/retention/notices";
import { ExportPanel } from "@/components/retention/export-panel";

type Formatter = Awaited<ReturnType<typeof getFormatter>>;

// "Dec 2, 2:14 PM" in the person's own time zone.
const dateTime = (format: Formatter, iso: string) =>
  format.dateTime(new Date(iso), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const primaryButton =
  "inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue px-4 text-sm font-medium text-white hover:opacity-90";
const outlineButton =
  "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-hair bg-surface px-4 text-sm font-medium hover:border-ink-3";

export default async function FilesPage({ searchParams }: PageProps<"/files">) {
  await guardPage("/files");
  const t = await getTranslations("files");
  const org = await getCurrentOrg();

  const header = (actions?: ReactNode) => (
    <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end lg:mb-8">
      <div className="min-w-0 flex-1">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );

  if (!org) {
    return (
      <>
        {header()}
        <Card><p className="text-ink-2">{t("noOrg")}</p></Card>
      </>
    );
  }

  const [files, fileRights, items, vaultRights, exportRight, projects] = await Promise.all([
    listFileGroups(org.id), filePermissions(org.id), listVaultItems(org.id), vaultPermissions(org.id),
    can("data.export", org.id), listVaultProjects(org.id),
  ]);
  // "Download your company's data" (the Owner: data.export), and the
  // message after building one (src/lib/retention/actions.ts).
  const exports = exportRight ? await listExports(org.id) : [];
  const exportNotice = readRetentionNotices(await searchParams);
  const tr = await getTranslations("retention");
  // The access log is read only by people allowed to (the Owner).
  const [opens, log] = vaultRights.canViewLog
    ? await Promise.all([lastOpens(org.id), accessLog(org.id)])
    : [new Map<string, VaultOpen>(), [] as AccessEntry[]];

  return (
    <>
      {header(
        <>
          {fileRights.canUpload && (
            <label htmlFor={UPLOAD_INPUT_ID} className={outlineButton}>
              <UploadIcon />
              {t("uploadButton")}
            </label>
          )}
          {vaultRights.canAdd && (
            <LoginDialog orgId={org.id} projects={projects} trigger={{ label: t("addLogin"), className: primaryButton, icon: <KeyIcon /> }} />
          )}
        </>,
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] xl:gap-6">
        <FilesCard orgId={org.id} files={files} rights={fileRights} />
        <div className="flex min-w-0 flex-col gap-5 xl:gap-6">
          <VaultCard orgId={org.id} items={items} opens={opens} rights={vaultRights} projects={projects} />
          {vaultRights.canViewLog && <AccessLogCard entries={log} />}
          {exportRight && (
            <div id="export">
              <Card title={tr("export.clientTitle")}>
                {(exportNotice.ok || exportNotice.error) && (
                  <p role={exportNotice.error ? "alert" : "status"} className="mb-4 text-sm">
                    {exportNotice.ok ? tr(`notices.ok.${exportNotice.ok}`) : tr(`notices.error.${exportNotice.error!}`)}
                  </p>
                )}
                <ExportPanel orgId={org.id} exports={exports} back="/files" />
              </Card>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

async function FilesCard({ orgId, files, rights }: {
  orgId: string;
  files: Awaited<ReturnType<typeof listFileGroups>>;
  rights: Awaited<ReturnType<typeof filePermissions>>;
}) {
  const t = await getTranslations("files");
  const format = await getFormatter();
  const who = (a: AddedBy) => (a.kind === "team" ? t("addedByTeam") : a.name ?? t("addedBySomeone"));
  const mayDelete = (f: FileItem) => rights.canDeleteAny || (rights.canDeleteOwn && !!f.uploaded_by && f.uploaded_by === rights.userId);
  // Name | added by | size | date | buttons (phones: name and buttons only).
  const columns = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 sm:grid-cols-[minmax(0,1fr)_9rem_5.5rem_4.5rem_5.5rem]";

  return (
    <Card title={t("projectFiles")} className="flex min-w-0 flex-col">
      {rights.canUpload && (
        <div className="mb-5">
          <UploadZone orgId={orgId} projects={files.projects} />
        </div>
      )}

      {files.count === 0 ? (
        <p className="text-sm text-ink-3">{t("none")}</p>
      ) : (
        <div className="flex flex-col gap-6">
          <div aria-hidden="true" className={`${columns} hidden font-mono text-[11px] uppercase tracking-widest text-ink-3 sm:grid`}>
            <span className="pl-12">{t("columns.name")}</span>
            <span>{t("columns.addedBy")}</span>
            <span>{t("columns.size")}</span>
            <span>{t("columns.date")}</span>
            <span />
          </div>
          {files.groups.map((group) => (
            <section key={group.projectId ?? "none"} aria-label={group.projectName ?? t("noProject")}>
              <h3 className="mb-2 flex items-center gap-2 text-sm font-medium text-ink-2">
                <FolderIcon />
                {group.projectId ? (
                  <Link href={`/projects/${group.projectId}`} className="hover:text-ink hover:underline">{group.projectName}</Link>
                ) : t("noProject")}
              </h3>
              <ul className="flex flex-col divide-y divide-hair border-t border-hair">
                {group.files.map((f) => (
                  <li key={f.id} data-testid="file-row" className={`${columns} py-3`}>
                    <span className="flex min-w-0 items-center gap-3">
                      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl border border-hair bg-surface-2 text-ink-2">
                        <FileIcon />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[15px] font-medium">{f.name}</span>
                        <span className="block truncate text-xs text-ink-3 sm:hidden">
                          {t("meta", { who: who(files.addedBy(f)), size: fileSize(format, Number(f.size_bytes)), date: shortDate(format, f.created_at) })}
                        </span>
                      </span>
                    </span>
                    <span className="hidden truncate text-sm text-ink-2 sm:block">{who(files.addedBy(f))}</span>
                    <span className="hidden font-mono text-sm text-ink-2 sm:block">{fileSize(format, Number(f.size_bytes))}</span>
                    <span className="hidden text-sm text-ink-2 sm:block">{shortDate(format, f.created_at)}</span>
                    <span className="flex items-center justify-end gap-1">
                      {/* A plain link: the server makes a 60-second link and sends the browser on. */}
                      <a href={`/files/${f.id}/download`} aria-label={t("download", { name: f.name })}
                        className="grid size-9 place-items-center rounded-lg text-ink-3 hover:bg-surface-2 hover:text-ink">
                        <DownloadIcon />
                      </a>
                      {mayDelete(f) && <DeleteFileButton fileId={f.id} name={f.name} />}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-hair pt-4 text-sm text-ink-3">
        <span className="flex items-center gap-2"><FolderIcon />{t("total", { count: files.count, size: fileSize(format, files.totalBytes) })}</span>
        <span className="flex items-center gap-2 sm:ml-auto"><LockIcon />{t("private")}</span>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------

async function VaultCard({ orgId, items, opens, rights, projects }: {
  orgId: string;
  items: Awaited<ReturnType<typeof listVaultItems>>;
  opens: Map<string, VaultOpen>;
  rights: Awaited<ReturnType<typeof vaultPermissions>>;
  projects: Awaited<ReturnType<typeof listVaultProjects>>;
}) {
  const t = await getTranslations("vault");
  const format = await getFormatter();

  return (
    <section id="vault" className="rounded-3xl border border-blue/30 bg-surface p-5 sm:p-7">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="font-display text-lg font-semibold tracking-tight sm:text-xl">{t("title")}</h2>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-blue/30 bg-blue/10 px-2.5 py-0.5 text-xs font-medium text-blue">
          <LockIcon />
          {t("sealed")}
        </span>
        {rights.canViewLog && (
          <a href="#access-log" className="ml-auto text-sm font-medium text-blue hover:underline">{t("accessLogLink")}</a>
        )}
      </div>
      <p className="mb-5 text-sm leading-relaxed text-ink-2">{t("intro")}</p>

      {items.length === 0 ? (
        <p className="text-sm text-ink-3">{t("none")}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((item) => {
            const opened = opens.get(item.id);
            return (
              <li key={item.id} data-testid="vault-item" className="rounded-2xl border border-hair bg-bg/40 p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl border border-hair bg-surface-2 text-ink-2">
                    <KeyIcon />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{item.system_name}</p>
                    <p className="truncate text-sm text-ink-3" data-testid="vault-hint">
                      {item.username_hint
                        ? t("item.hint", { type: t(`form.types.${item.type}`), hint: item.username_hint })
                        : t(`form.types.${item.type}`)}
                    </p>
                  </div>
                  {/* The secret is never shown to a client: only dots. */}
                  <span aria-hidden="true" className="font-mono tracking-[0.3em] text-ink-3">••••••••</span>
                  <span className="sr-only">{t("item.hidden")}</span>
                  {rights.canAdd && (
                    <LoginDialog orgId={orgId} projects={projects}
                      item={{ id: item.id, systemName: item.system_name, type: item.type, projectId: item.project_id }}
                      trigger={{
                        label: t("item.replace"),
                        className: "min-h-9 rounded-lg border border-hair px-3 text-sm font-medium hover:border-ink-3",
                      }} />
                  )}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-hair pt-3 text-sm text-ink-3">
                  <span>{t("item.lastReplaced", { date: shortDate(format, item.last_replaced_at) })}</span>
                  {item.delete_on && <span className="text-amber" data-testid="vault-delete-on">{t("item.deleteOn", { date: shortDate(format, item.delete_on) })}</span>}
                  {rights.canDelete && <span className="ml-auto"><DeleteLoginButton itemId={item.id} systemName={item.system_name} /></span>}
                  {rights.canViewLog && (
                    <p className="flex w-full items-start gap-2" data-testid="vault-opened">
                      <span className="mt-0.5 shrink-0"><EyeIcon /></span>
                      <span>
                        {opened
                          ? t.rich("item.opened", {
                              name: opened.actor_name ?? t("item.someone"),
                              date: dateTime(format, opened.at),
                              strong: (chunks) => <strong className="font-medium text-ink">{chunks}</strong>,
                            })
                          : t("item.neverOpened")}
                        {opened?.reason && <> · {t("item.reason", { reason: opened.reason })}</>}
                      </span>
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-5 text-sm leading-relaxed text-ink-3">{t("footer")}</p>
    </section>
  );
}

// The Owner's list: who opened a saved login, and who viewed the portal as
// the client, with the name and the time (plan decision Q6).
async function AccessLogCard({ entries }: { entries: AccessEntry[] }) {
  const t = await getTranslations("vault.accessLog");
  const format = await getFormatter();
  return (
    <section id="access-log" className="scroll-mt-24 rounded-3xl border border-hair bg-surface p-5 sm:p-7">
      <h2 className="font-display text-lg font-semibold tracking-tight sm:text-xl">{t("title")}</h2>
      <p className="mt-1 mb-4 text-sm text-ink-2">{t("intro")}</p>
      {entries.length === 0 ? (
        <p className="text-sm text-ink-3">{t("none")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-hair" data-testid="access-log">
          {entries.map((entry, i) => (
            <li key={`${entry.kind}-${entry.at}-${i}`} className="flex flex-col gap-0.5 py-3 first:pt-0 last:pb-0 text-sm">
              <p className="text-ink-2">
                {t.rich(entry.kind === "reveal" ? "opened" : "viewedAs", {
                  name: entry.name ?? t("someone"),
                  system: entry.kind === "reveal" ? entry.system : "",
                  strong: (chunks) => <strong className="font-medium text-ink">{chunks}</strong>,
                })}
              </p>
              <p className="text-ink-3">
                {dateTime(format, entry.at)}
                {entry.reason && <> · {t("reason", { reason: entry.reason })}</>}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
