// Content > Translations (/team/content/translations, content.manage):
// the translation workflow (plan.md "Translation workflow"). Spanish first.
//
// Two parts (?tab=):
//   * Screen texts (default): every text of messages/en.json, grouped by its
//     first key part ("namespace"), with how many are missing, out of date
//     (the English changed since) or waiting for review. Open a namespace
//     (?ns=) to edit, save as draft, approve or throw away each text, or to
//     have the AI draft the missing and out-of-date ones. Only approved
//     texts are shown in the portal.
//   * Help pages (?tab=help): each English help page and its translation:
//     draft one with the AI, edit it in the help editor, approve (publish).
//
// The states are worked out in src/lib/translation/status.ts; the actions
// are in src/lib/translation/actions.ts.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isTranslatedLocale, translatedLocales, type TranslatedLocale } from "@/i18n/locales";
import { countByNamespace, type HelpState, type LiveState } from "@/lib/translation/status";
import { helpItems, uiItems } from "@/lib/translation/queries";
import { readNotices } from "@/lib/translation/notices";
import { approveHelp, draftHelpWithAi, draftUiWithAi, saveUiText } from "@/lib/translation/actions";
import { ContentTabs } from "@/components/toolkit/content-parts";
import { Empty, PageHeader, Panel, Pill, buttonPrimary, buttonSecondary, input, type Tone } from "@/components/team/parts";
import { Toast } from "@/components/ui/toast";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const LIVE_TONE: Record<LiveState, Tone> = { missing: "red", outdated: "amber", done: "mint" };
const HELP_TONE: Record<HelpState, Tone> = { missing: "red", review: "blue", outdated: "amber", done: "mint" };

export default async function TranslationsPage({ searchParams }: PageProps<"/team/content/translations">) {
  await guardPage("/team/content/translations");
  const t = await getTranslations("translation.team");
  if (!(await can("content.manage"))) return <Panel><Empty>{t("notAllowed")}</Empty></Panel>;
  const params = await searchParams;
  const lang = one(params.lang);
  const locale: TranslatedLocale = isTranslatedLocale(lang) ? lang : translatedLocales[0];
  const tab = one(params.tab) === "help" ? "help" : "ui";
  const notices = readNotices(params);
  const link = (extra: Record<string, string>) => `?${new URLSearchParams({ lang: locale, ...extra })}`;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary", { language: t(`languages.${locale}`) })} />
      <ContentTabs open="translations" />
      {(notices.ok || notices.error) && (
        <div className={notices.error ? "mb-5 flex flex-col gap-2" : undefined}>
          {notices.ok && (
            <Toast>
              {t(`notices.ok.${notices.ok}`, { drafted: notices.drafted, rejected: notices.rejected })}
            </Toast>
          )}
          {notices.error && (
            <p role="alert" className="rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">
              {t(`notices.error.${notices.error}`)}
            </p>
          )}
        </div>
      )}
      <nav className="mb-5 flex flex-wrap gap-2" aria-label={t("partsLabel")}>
        {(["ui", "help"] as const).map((p) => (
          <Link key={p} href={link(p === "help" ? { tab: "help" } : {})} aria-current={p === tab ? "page" : undefined}
            className={`rounded-lg border px-3 py-1.5 text-sm ${p === tab ? "border-blue/40 bg-blue/10 text-ink" : "border-hair text-ink-2 hover:border-ink-3"}`}>
            {t(`parts.${p}`)}
          </Link>
        ))}
      </nav>
      {tab === "help"
        ? <HelpPart locale={locale} />
        : <UiPart locale={locale} ns={one(params.ns)} showAll={one(params.show) === "all"} link={link} />}
    </>
  );
}

// ---------------------------------------------------------------------
// Screen texts
// ---------------------------------------------------------------------

async function UiPart({ locale, ns, showAll, link }: {
  locale: TranslatedLocale; ns?: string; showAll: boolean; link: (extra: Record<string, string>) => string;
}) {
  const t = await getTranslations("translation.team");
  const items = await uiItems(locale);
  const counts = countByNamespace(items);
  const open = counts.find((c) => c.namespace === ns);

  // The overview: one row per namespace.
  if (!open) {
    return (
      <Panel title={t("ui.overview")}>
        <p className="mb-3 text-sm text-ink-2">{t("ui.overviewHint")}</p>
        <div className="overflow-x-auto">
          {/* Scrolls sideways on its own if a phone is too narrow for every column. */}
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-ink-3">
            <tr>
              <th className="py-2 pr-4 font-normal">{t("ui.col.namespace")}</th>
              <th className="py-2 pr-4 font-normal">{t("ui.col.missing")}</th>
              <th className="py-2 pr-4 font-normal">{t("ui.col.outdated")}</th>
              <th className="py-2 pr-4 font-normal">{t("ui.col.review")}</th>
              <th className="py-2 font-normal">{t("ui.col.total")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hair">
            {counts.map((c) => (
              <tr key={c.namespace}>
                <td className="py-2 pr-4">
                  <Link href={link({ ns: c.namespace })} className="font-mono hover:text-blue">{c.namespace}</Link>
                </td>
                <td className={`py-2 pr-4 ${c.missing ? "text-red" : "text-ink-3"}`}>{c.missing}</td>
                <td className={`py-2 pr-4 ${c.outdated ? "text-amber" : "text-ink-3"}`}>{c.outdated}</td>
                <td className={`py-2 pr-4 ${c.review ? "text-blue" : "text-ink-3"}`}>{c.review}</td>
                <td className="py-2 text-ink-3">{c.total}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </Panel>
    );
  }

  // One namespace: the texts that need work (or all of them).
  const list = items.filter((i) => i.namespace === open.namespace && (showAll || i.state !== "done" || i.draft));
  return (
    <Panel title={open.namespace} action={{ href: link({}), label: t("ui.back") }}>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <form action={draftUiWithAi}>
          <input type="hidden" name="lang" value={locale} />
          <input type="hidden" name="ns" value={open.namespace} />
          <button type="submit" className={buttonPrimary} disabled={open.missing + open.outdated === 0}>{t("ui.aiDraft")}</button>
        </form>
        <p className="text-xs text-ink-3">{t("ui.aiDraftHint")}</p>
        <Link href={link(showAll ? { ns: open.namespace } : { ns: open.namespace, show: "all" })}
          className="ml-auto text-sm text-ice hover:underline">
          {showAll ? t("ui.showTodo") : t("ui.showAll")}
        </Link>
      </div>
      {list.length === 0 ? <Empty>{t("ui.allDone")}</Empty> : (
        <ul className="flex flex-col divide-y divide-hair">
          {list.map((i) => (
            <li key={i.key} className="flex flex-col gap-2 py-4 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-ink-3">{i.key}</span>
                <span className="ml-auto flex flex-wrap gap-2">
                  <Pill tone={LIVE_TONE[i.state]}>{t(`ui.state.${i.state}`)}</Pill>
                  {i.from && <Pill tone="neutral">{t(`ui.from.${i.from}`)}</Pill>}
                  {i.draft && <Pill tone="blue">{i.draft.ai_drafted ? t("ui.aiDraftPill") : t("ui.draftPill")}</Pill>}
                  {i.draftOutdated && <Pill tone="amber">{t("ui.draftOutdated")}</Pill>}
                </span>
              </div>
              <p><span className="text-ink-3">{t("ui.english")} </span>{i.english}</p>
              {i.live && <p lang={locale}><span className="text-ink-3">{t("ui.live")} </span>{i.live}</p>}
              <form action={saveUiText} className="flex flex-col gap-2">
                <input type="hidden" name="lang" value={locale} />
                <input type="hidden" name="key" value={i.key} />
                {/* The English this person sees: approving against older English is refused. */}
                <input type="hidden" name="hash" value={i.hash} />
                <textarea name="text" lang={locale} rows={Math.min(8, Math.max(2, Math.ceil(i.english.length / 90)))}
                  maxLength={5000} defaultValue={i.draft?.text ?? i.live ?? ""} aria-label={t("ui.textLabel", { key: i.key })}
                  className={`${input} text-sm`} />
                <div className="flex flex-wrap gap-2">
                  <button type="submit" name="intent" value="approve" className={buttonPrimary}>{t("ui.approve")}</button>
                  <button type="submit" name="intent" value="draft" className={buttonSecondary}>{t("ui.saveDraft")}</button>
                  {i.draft && (
                    <button type="submit" name="intent" value="discard" formNoValidate className={buttonSecondary}>
                      {t("ui.discard")}
                    </button>
                  )}
                </div>
              </form>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------
// Help pages
// ---------------------------------------------------------------------

async function HelpPart({ locale }: { locale: TranslatedLocale }) {
  const t = await getTranslations("translation.team");
  const items = await helpItems(locale);
  return (
    <Panel title={t("help.title")}>
      <p className="mb-3 text-sm text-ink-2">{t("help.hint")}</p>
      {items.length === 0 ? <Empty>{t("help.none")}</Empty> : (
        <ul className="flex flex-col divide-y divide-hair text-sm">
          {items.map(({ english, translated, hash, state }) => (
            <li key={english.id} className="flex flex-wrap items-center gap-3 py-3">
              <span className="min-w-0">
                <Link href={`/team/content/help/${english.id}`} className="font-medium hover:text-blue">{english.title}</Link>
                {translated && <span lang={locale} className="block text-ink-3">{translated.title}</span>}
                <span className="block font-mono text-xs text-ink-3">{english.slug}</span>
              </span>
              <span className="ml-auto flex flex-wrap items-center gap-2">
                <Pill tone={HELP_TONE[state]}>{t(`help.state.${state}`)}</Pill>
                {translated && (
                  <Link href={`/team/content/help/${translated.id}`} className="text-sm text-ice hover:underline">{t("help.edit")}</Link>
                )}
                {state !== "done" && (
                  <form action={draftHelpWithAi}>
                    <input type="hidden" name="lang" value={locale} />
                    <input type="hidden" name="slug" value={english.slug} />
                    <button type="submit" className={buttonSecondary}
                      title={translated?.published ? t("help.redraftWarning") : undefined}>
                      {translated ? t("help.aiRedraft") : t("help.aiDraft")}
                    </button>
                  </form>
                )}
                {translated && state !== "done" && (
                  <form action={approveHelp}>
                    <input type="hidden" name="lang" value={locale} />
                    <input type="hidden" name="id" value={translated.id} />
                    <input type="hidden" name="hash" value={hash} />
                    <button type="submit" className={buttonPrimary}>{t("help.approve")}</button>
                  </form>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
