// Team settings (/team/settings): lists the whole team uses.
// For now one list: the standard MioDio Command Center bots (Rob 2026-12-14).
// Every team member can read it (they tick these bots on MCC quotes); only
// settings.manage (admins and superadmins) can add, change or delete. The
// database checks that again on every change.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { listStandardBots } from "@/lib/bots/queries";
import { testToolsOn } from "@/lib/bots/test-tools";
import Link from "next/link";
import { addStandardBot, deleteStandardBot, saveStandardBot } from "@/lib/bots/actions";
import { readNotices } from "@/lib/agreements/notices";
import { AgreementNotices } from "@/components/agreements/notices";
import { Empty, Field, PageHeader, Panel, Pill, buttonDanger, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";

export default async function TeamSettingsPage({ searchParams }: PageProps<"/team/settings">) {
  await guardPage("/team/settings");
  const notices = readNotices(await searchParams);
  const t = await getTranslations("teamSettings");
  const [bots, mayEdit] = await Promise.all([listStandardBots(), can("settings.manage")]);

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary")} />
      <AgreementNotices {...notices} />
      {/* The test site's website chat test (MCC bots part 3). */}
      {testToolsOn() && mayEdit && (
        <p className="mb-4 text-sm"><Link href="/team/settings/test-chat" className="text-blue hover:underline">{t("testChat.link")}</Link></p>
      )}

      <Panel id="bots" title={t("bots.title")}>
        <p className="mb-4 max-w-3xl text-sm text-ink-2">{t("bots.intro")}</p>
        {!mayEdit && <p className="mb-4 text-sm text-ink-3">{t("bots.readOnly")}</p>}
        {bots.length === 0 ? <Empty>{t("bots.none")}</Empty> : (
          <ol className="flex flex-col divide-y divide-hair">
            {bots.map((b) => (
              <li key={b.id} className="py-3 first:pt-0 last:pb-0">
                {mayEdit ? (
                  // One form per bot: its name, what it does, and whether it is still offered.
                  <div className="flex flex-wrap items-end gap-3">
                    <form action={saveStandardBot} className="flex flex-1 flex-wrap items-end gap-3">
                      <input type="hidden" name="bot" value={b.id} />
                      <Field label={t("bots.name")} className="w-56">
                        <input name="name" required maxLength={120} defaultValue={b.name} className={input} />
                      </Field>
                      <Field label={t("bots.description")} className="min-w-64 flex-1">
                        <input name="description" required maxLength={1000} defaultValue={b.description} className={input} />
                      </Field>
                      <label className="flex items-center gap-2 pb-2 text-sm">
                        <input type="checkbox" name="active" defaultChecked={b.active} />
                        {t("bots.active")}
                      </label>
                      <button type="submit" className={buttonSecondary}>{t("bots.save")}</button>
                    </form>
                    <form action={deleteStandardBot}>
                      <input type="hidden" name="bot" value={b.id} />
                      <button type="submit" className={buttonDanger}>{t("bots.delete")}</button>
                    </form>
                  </div>
                ) : (
                  // Read-only view for people who can't change the list.
                  <p className="text-sm">
                    <span className="font-medium">{b.name}</span>
                    <span className="text-ink-2">: {b.description}</span>
                    {!b.active && <span className="ml-2"><Pill tone="amber">{t("bots.off")}</Pill></span>}
                  </p>
                )}
              </li>
            ))}
          </ol>
        )}
      </Panel>

      {mayEdit && (
        <Panel title={t("bots.addTitle")} className="mt-5">
          <form action={addStandardBot} className="flex flex-wrap items-end gap-3">
            <Field label={t("bots.name")} className="w-56">
              <input name="name" required maxLength={120} className={input} />
            </Field>
            <Field label={t("bots.description")} className="min-w-64 flex-1">
              <input name="description" required maxLength={1000} className={input} />
            </Field>
            <button type="submit" className={buttonPrimary}>{t("bots.add")}</button>
          </form>
          <p className="mt-3 text-xs text-ink-3">{t("bots.addHint")}</p>
        </Panel>
      )}
    </>
  );
}
