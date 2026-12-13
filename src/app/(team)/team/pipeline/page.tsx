// The pipeline board (/team/pipeline): every lead and deal from first visit
// to won or lost, one column per pipeline stage (set on /team/pipeline/stages).
// Each card shows the company, its value when known, where it came from, its
// owner, how long it has sat in its column and its next session, and links
// to the lead page (/team/leads/<company id>) where the session brief is.
// Cards move by drag-and-drop or with the "Move or assign" form on the card
// (src/components/pipeline/board.tsx). Filters: owner and source.
//
// Who sees what is decided by the database (crm.manage): admins see every
// deal, a manager only their own leads. Data: src/lib/pipeline/queries.ts.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getMe } from "@/lib/team/queries";
import { getBoard } from "@/lib/pipeline/queries";
import { DEAL_SOURCES, boardPath, parseFilters } from "@/lib/pipeline/logic";
import { readPipelineNotices } from "@/lib/pipeline/notices";
import { dollars, moment } from "@/lib/team/format";
import { Empty, PageHeader, Panel, buttonSecondary, input } from "@/components/team/parts";
import { PipelineNotices } from "@/components/pipeline/notices";
import { PipelineBoard, type ColumnView } from "@/components/pipeline/board";

export default async function PipelinePage({ searchParams }: PageProps<"/team/pipeline">) {
  await guardPage("/team/pipeline");
  const params = await searchParams;
  const filters = parseFilters((name) => params[name]);
  const t = await getTranslations("pipeline");
  const tb = await getTranslations("team.booking");
  const format = await getFormatter();

  const [crm, settings, me] = await Promise.all([can("crm.manage"), can("settings.manage"), getMe()]);
  if (!crm || !me) {
    return (
      <>
        <PageHeader eyebrow={t("eyebrow")} title={t("title")} />
        <Panel><Empty>{t("noAccess")}</Empty></Panel>
      </>
    );
  }
  const board = await getBoard(filters);

  // Money as whole dollars (the database keeps cents), times as "Tue, Dec 9, 10:00 AM".
  const money = (cents: number) => dollars(format, cents / 100);
  const columns: ColumnView[] = board.columns.map((c) => ({
    stage: c.stage,
    valueText: c.valueCents > 0 ? money(c.valueCents) : null,
    cards: c.cards.map((card) => ({
      id: card.id, orgId: card.orgId, company: card.company, title: card.title, stageId: card.stageId,
      daysInStage: card.daysInStage, valueText: card.valueCents === null ? null : money(card.valueCents),
      source: card.source, ownerId: card.ownerId, ownerName: card.ownerName, nextStep: card.nextStep,
      closeReason: card.closeReason, hasBrief: card.hasBrief,
      session: card.session ? {
        id: card.session.id,
        held: card.session.status === "held",
        typeLabel: tb.has(`types.${card.session.type}`) ? tb(`types.${card.session.type}` as "types.clarity_remote") : card.session.type,
        when: moment(format, card.session.startsAt),
      } : null,
    })),
  }));
  const active = board.staff.filter((s) => s.active);
  const isAdmin = me.role === "admin" || me.role === "superadmin";
  const filtered = !!(filters.owner || filters.source);

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary", { count: board.total })}
        right={
          <div className="flex items-center gap-4 text-sm">
            <Link href="/team/leads" className="font-medium text-blue hover:underline">{t("leadsList")}</Link>
            {settings && <Link href="/team/pipeline/stages" className="font-medium text-blue hover:underline">{t("editColumns")}</Link>}
          </div>
        } />
      <PipelineNotices {...readPipelineNotices(params)} />

      {/* Filters: a plain GET form, so the filtered board has its own address. */}
      <form method="get" action="/team/pipeline" className="mb-5 flex flex-wrap items-end gap-3" aria-label={t("filters.label")}>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-3">{t("filters.owner")}</span>
          <select name="owner" defaultValue={filters.owner ?? ""} className={input}>
            <option value="">{t("filters.everyone")}</option>
            <option value="none">{t("card.noOwner")}</option>
            {active.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-3">{t("filters.source")}</span>
          <select name="source" defaultValue={filters.source ?? ""} className={input}>
            <option value="">{t("filters.allSources")}</option>
            {DEAL_SOURCES.map((s) => <option key={s} value={s}>{t(`sources.${s}`)}</option>)}
          </select>
        </label>
        <button type="submit" className={buttonSecondary}>{t("filters.apply")}</button>
        {filtered && <Link href={boardPath({ owner: null, source: null })} className="pb-2 text-sm text-blue hover:underline">{t("filters.clear")}</Link>}
      </form>

      <p className="mb-3 text-xs text-ink-3">{t("hint")}</p>
      <PipelineBoard columns={columns} staff={active.map((s) => ({ userId: s.userId, name: s.name }))}
        me={{ userId: me.userId, isAdmin }} filters={filters} />
    </>
  );
}
