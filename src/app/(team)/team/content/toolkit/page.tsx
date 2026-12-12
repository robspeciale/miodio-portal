// Team > Content > Toolkit (/team/content/toolkit, content.manage): every
// toolkit item, shown or hidden, with its click count, a form to edit each
// one, and a form to add a new one. Audience decides who sees an item:
// everyone (the marketing site too), leads and clients, or clients only.
// "Retire" hides an item but keeps it and its click history.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { listTeamToolkit, type TeamToolkitItem } from "@/lib/toolkit/queries";
import { saveToolkitItem, setToolkitPublished } from "@/lib/toolkit/actions";
import { readNotices } from "@/lib/toolkit/notices";
import { AUDIENCES, KINDS } from "@/lib/toolkit/rules";
import { Empty, Field, PageHeader, Panel, Pill, buttonPrimary, buttonSecondary, input, summaryLink } from "@/components/team/parts";
import { ContentNotices, ContentTabs } from "@/components/toolkit/content-parts";

// The add/edit form; "item" is empty for a new one.
async function ItemForm({ item }: { item?: TeamToolkitItem }) {
  const t = await getTranslations("toolkit.team");
  const tk = await getTranslations("toolkit.page.kind");
  return (
    <form action={saveToolkitItem} className="flex flex-col gap-3">
      {item && <input type="hidden" name="id" value={item.id} />}
      <Field label={t("titleLabel")}><input name="title" required maxLength={200} defaultValue={item?.title} className={input} /></Field>
      <Field label={t("slug")}><input name="slug" required pattern="[a-z0-9-]{1,80}" defaultValue={item?.slug} className={input} /></Field>
      <Field label={t("summaryLabel")}><textarea name="summary" rows={2} maxLength={500} defaultValue={item?.summary ?? ""} className={`${input} resize-y`} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("kindLabel")}>
          <select name="kind" defaultValue={item?.kind ?? "template"} className={input}>
            {KINDS.map((k) => <option key={k} value={k}>{tk(k)}</option>)}
          </select>
        </Field>
        <Field label={t("audienceLabel")}>
          <select name="audience" defaultValue={item?.audience ?? "public"} className={input}>
            {AUDIENCES.map((a) => <option key={a} value={a}>{t(`audience.${a}`)}</option>)}
          </select>
        </Field>
        <Field label={t("category")}><input name="category" maxLength={60} defaultValue={item?.category ?? ""} className={input} /></Field>
        <Field label={t("position")}><input name="position" type="number" min={0} max={10000} defaultValue={item?.position ?? 0} className={input} /></Field>
      </div>
      <Field label={t("url")}><input name="url" type="url" pattern="https://.*" maxLength={2000} defaultValue={item?.url ?? ""} className={input} /></Field>
      <Field label={t("affiliateUrl")}><input name="affiliate_url" type="url" pattern="https://.*" maxLength={2000} defaultValue={item?.affiliate_url ?? ""} className={input} /></Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="published" defaultChecked={item?.published ?? false} />{t("published")}
      </label>
      <button type="submit" className={buttonPrimary}>{item ? t("save") : t("create")}</button>
    </form>
  );
}

export default async function ToolkitTeamPage({ searchParams }: PageProps<"/team/content/toolkit">) {
  await guardPage("/team/content/toolkit");
  const notices = readNotices(await searchParams);
  const t = await getTranslations("toolkit.team");
  const tc = await getTranslations("toolkit.content");
  const tk = await getTranslations("toolkit.page.kind");
  if (!(await can("content.manage"))) return <Panel><Empty>{tc("notAllowed")}</Empty></Panel>;
  const items = await listTeamToolkit();

  return (
    <>
      <PageHeader eyebrow={tc("eyebrow")} title={t("title")} summary={t("summary")} />
      <ContentTabs open="toolkit" />
      <ContentNotices {...notices} />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <Panel title={t("items")}>
          {items.length === 0 ? <Empty>{t("none")}</Empty> : (
            <ul className="flex flex-col divide-y divide-hair text-sm">
              {items.map((item) => (
                <li key={item.id} className="flex flex-col gap-2 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-medium">{item.title}</span>
                    <span className="font-mono text-xs text-ink-3">{item.slug} · {tk(item.kind)}{item.category ? ` · ${item.category}` : ""}</span>
                    <Pill tone={item.published ? "blue" : "neutral"}>{item.published ? t("active") : t("retired")}</Pill>
                    <span className="text-xs text-ink-3">{t(`audience.${item.audience}`)}</span>
                    <span className="ml-auto text-xs text-ink-2">{t("clicks", { count: item.clicks })}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <details className="flex-1">
                      <summary className={summaryLink}>{t("edit")}</summary>
                      <div className="mt-3 max-w-xl"><ItemForm item={item} /></div>
                    </details>
                    <form action={setToolkitPublished}>
                      <input type="hidden" name="id" value={item.id} />
                      <input type="hidden" name="publish" value={item.published ? "false" : "true"} />
                      <button type="submit" className={buttonSecondary}>{item.published ? t("retire") : t("restore")}</button>
                    </form>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title={t("add")}><ItemForm /></Panel>
      </div>
    </>
  );
}
