"use client";
// The pipeline board itself: one column per pipeline stage, one card per deal.
// It runs in the browser only for drag-and-drop; everything else is plain
// HTML forms that post to server actions, so the board also works with the
// keyboard alone (and without JavaScript):
//   * drag a card onto another column (mouse or touch-pad), or
//   * open "Move or assign" on the card, pick a column and press Move.
// Dropping a card on a won or lost column opens a small dialog asking for the
// reason first; the same reason field sits in the card's own form.
// The page (src/app/(team)/team/pipeline/page.tsx) fetches the data and
// formats money and dates; this file only draws and sends forms.
// Uses plain HTML drag-and-drop (no extra library).
import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type DragEvent } from "react";
import { useTranslations } from "next-intl";
import { assignDealOwner, moveDeal } from "@/lib/pipeline/actions";
import { decideBooking } from "@/lib/team/actions";
import type { BoardFilters, BoardStage, DealSource } from "@/lib/pipeline/logic";
import { REASON_MAX } from "@/lib/pipeline/logic";

// A card as the page hands it over (money and times already formatted).
export type CardView = {
  id: string;
  orgId: string;
  company: string;
  title: string;
  stageId: string;
  daysInStage: number;
  valueText: string | null;   // "$4,990", or null when there is no price yet
  source: DealSource;
  ownerId: string | null;
  ownerName: string | null;
  nextStep: string | null;
  closeReason: string | null;
  hasBrief: boolean;
  session: { id: string; held: boolean; typeLabel: string; when: string } | null;
};
export type ColumnView = { stage: BoardStage; cards: CardView[]; valueText: string | null };

type Props = {
  columns: ColumnView[];
  staff: { userId: string; name: string }[];  // active team members, for "Owner"
  me: { userId: string; isAdmin: boolean };
  filters: BoardFilters;
};

// Small shared styles (same look as the other team screens).
const field = "w-full rounded-lg border border-hair bg-surface-2 px-2.5 py-1.5 text-sm focus:border-blue focus:outline-none";
const primary = "inline-flex items-center justify-center rounded-lg bg-blue px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50";
const secondary = "inline-flex items-center justify-center rounded-lg border border-hair bg-surface-2 px-3 py-1.5 text-sm hover:border-ink-3";

// The board's filters as hidden fields, so every form comes back to the same view.
function FilterFields({ filters }: { filters: BoardFilters }) {
  return (
    <>
      {filters.owner && <input type="hidden" name="owner" value={filters.owner} />}
      {filters.source && <input type="hidden" name="source" value={filters.source} />}
    </>
  );
}

export function PipelineBoard({ columns, staff, me, filters }: Props) {
  const t = useTranslations("pipeline");
  const [dragging, setDragging] = useState<string | null>(null);   // the card being dragged
  const [over, setOver] = useState<string | null>(null);           // the column under it
  const [closing, setClosing] = useState<{ card: CardView; stage: BoardStage } | null>(null);
  const [pending, startTransition] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);

  // Open the reason dialog as a real modal (it keeps the keyboard focus inside).
  useEffect(() => {
    if (closing) dialog.current?.showModal();
  }, [closing]);

  const cards = columns.flatMap((c) => c.cards);

  // A card was dropped on a column.
  function drop(event: DragEvent, stage: BoardStage) {
    event.preventDefault();
    setOver(null);
    const card = cards.find((c) => c.id === event.dataTransfer.getData("text/plain"));
    setDragging(null);
    if (!card || card.stageId === stage.id) return;
    // Won and lost need a reason: ask first.
    if (stage.outcome !== "open") {
      setClosing({ card, stage });
      return;
    }
    // An open column: send the same form the card's "Move" button sends.
    const form = new FormData();
    form.set("deal", card.id);
    form.set("stage", stage.id);
    if (filters.owner) form.set("owner", filters.owner);
    if (filters.source) form.set("source", filters.source);
    startTransition(async () => {
      await moveDeal(form);
    });
  }

  return (
    <>
      <div className="flex gap-4 overflow-x-auto pb-4" aria-busy={pending}>
        {columns.map(({ stage, cards: list, valueText }) => (
          <section
            key={stage.id}
            aria-labelledby={`stage-${stage.id}`}
            onDragOver={(e) => { if (dragging) { e.preventDefault(); setOver(stage.id); } }}
            onDragLeave={() => setOver((o) => (o === stage.id ? null : o))}
            onDrop={(e) => drop(e, stage)}
            className={`flex w-72 shrink-0 flex-col gap-3 rounded-2xl border p-3 transition-colors ${
              over === stage.id ? "border-blue bg-blue/5" : "border-hair bg-surface"
            }`}
          >
            <header className="flex items-baseline gap-2 px-1">
              <h2 id={`stage-${stage.id}`} className="flex-1 font-display text-sm font-semibold">
                {stage.name}
                {stage.outcome !== "open" && (
                  <span className={`ml-2 font-mono text-[10px] uppercase tracking-[0.15em] ${stage.outcome === "won" ? "text-blue" : "text-ink-3"}`}>
                    {t(`outcome.${stage.outcome}`)}
                  </span>
                )}
              </h2>
              <span className="font-mono text-xs text-ink-3">{t("count", { count: list.length })}</span>
            </header>
            {valueText && <p className="px-1 font-mono text-[11px] text-ink-3">{t("columnValue", { value: valueText })}</p>}
            {list.length === 0 && <p className="px-1 py-4 text-center text-sm text-ink-3">{t("emptyColumn")}</p>}
            {list.map((card) => (
              <Card key={card.id} card={card} columns={columns} staff={staff} me={me} filters={filters}
                dragging={dragging === card.id}
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", card.id);
                  e.dataTransfer.effectAllowed = "move";
                  setDragging(card.id);
                }}
                onDragEnd={() => { setDragging(null); setOver(null); }} />
            ))}
          </section>
        ))}
      </div>

      {/* The reason dialog for a card dropped on a won or lost column. */}
      <dialog ref={dialog} onClose={() => setClosing(null)}
        className="m-auto w-full max-w-md rounded-2xl border border-hair bg-surface p-5 text-ink backdrop:bg-black/50">
        {closing && (
          <form action={moveDeal} className="flex flex-col gap-3">
            <h2 className="font-display text-base font-semibold">
              {t(closing.stage.outcome === "won" ? "closeDialog.wonTitle" : "closeDialog.lostTitle", { company: closing.card.company })}
            </h2>
            <input type="hidden" name="deal" value={closing.card.id} />
            <input type="hidden" name="stage" value={closing.stage.id} />
            <FilterFields filters={filters} />
            <label className="flex flex-col gap-1">
              <span className="text-xs text-ink-3">{t("closeDialog.reason")}</span>
              <textarea name="reason" required maxLength={REASON_MAX} rows={3} autoFocus className={field} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className={secondary} onClick={() => dialog.current?.close()}>{t("closeDialog.cancel")}</button>
              <button type="submit" className={primary}>{t("closeDialog.save")}</button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}

// One card: what the deal is, who has it, how long it has waited, the next
// session, and the "Move or assign" forms.
function Card({ card, columns, staff, me, filters, dragging, onDragStart, onDragEnd }: {
  card: CardView;
  columns: ColumnView[];
  staff: Props["staff"];
  me: Props["me"];
  filters: BoardFilters;
  dragging: boolean;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
}) {
  const t = useTranslations("pipeline");
  const leadHref = `/team/leads/${card.orgId}`;
  const others = columns.map((c) => c.stage).filter((s) => s.id !== card.stageId);

  return (
    <article draggable onDragStart={onDragStart} onDragEnd={onDragEnd}
      aria-label={card.company}
      className={`flex cursor-grab flex-col gap-2 rounded-xl border border-hair bg-surface-2 p-3 text-sm active:cursor-grabbing ${dragging ? "opacity-50" : ""}`}>
      <div>
        <Link href={leadHref} className="font-medium hover:text-blue">{card.company}</Link>
        {card.title !== card.company && <p className="text-xs text-ink-3">{card.title}</p>}
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-ink-3">{t("card.value")}</dt>
        <dd>{card.valueText ?? <span className="text-ink-3">{t("card.toQuote")}</span>}</dd>
        <dt className="text-ink-3">{t("card.source")}</dt>
        <dd>{t(`sources.${card.source}`)}</dd>
        <dt className="text-ink-3">{t("card.owner")}</dt>
        <dd>{card.ownerName ?? <span className="text-amber">{t("card.noOwner")}</span>}</dd>
        <dt className="text-ink-3">{t("card.age")}</dt>
        <dd>{t("card.days", { count: card.daysInStage })}</dd>
        {card.session && (
          <>
            <dt className="text-ink-3">{t("card.session")}</dt>
            <dd>
              {card.session.typeLabel} · {card.session.when}
              {card.session.held && <span className="ml-1 text-amber">{t("card.held")}</span>}
            </dd>
          </>
        )}
        {card.nextStep && (
          <>
            <dt className="text-ink-3">{t("card.nextStep")}</dt>
            <dd>{card.nextStep}</dd>
          </>
        )}
        {card.closeReason && (
          <>
            <dt className="text-ink-3">{t("card.reason")}</dt>
            <dd>{card.closeReason}</dd>
          </>
        )}
      </dl>

      {/* A held Strategy Session: confirm or decline right here (crm.manage). */}
      {card.session?.held && (
        <div className="flex gap-2">
          {(["confirm", "decline"] as const).map((decision) => (
            <form key={decision} action={decideBooking}>
              <input type="hidden" name="booking" value={card.session!.id} />
              <input type="hidden" name="org" value={card.orgId} />
              <input type="hidden" name="decision" value={decision} />
              <button type="submit" className={decision === "confirm" ? primary : secondary}>{t(`card.${decision}`)}</button>
            </form>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        <Link href={leadHref} className="font-medium text-blue hover:underline">
          {card.hasBrief ? t("card.openBrief") : t("card.openLead")}
        </Link>
      </div>

      {/* The keyboard path: move to a column, set the owner. */}
      <details className="text-xs">
        <summary className="cursor-pointer font-medium text-blue">{t("card.actions")}</summary>
        <form action={moveDeal} className="mt-2 flex flex-col gap-2">
          <input type="hidden" name="deal" value={card.id} />
          <FilterFields filters={filters} />
          <label className="flex flex-col gap-1">
            <span className="text-ink-3">{t("card.moveTo")}</span>
            <select name="stage" required className={field} defaultValue="">
              <option value="" disabled>{t("card.pickColumn")}</option>
              {others.map((s) => (
                <option key={s.id} value={s.id}>{s.outcome === "open" ? s.name : `${s.name} (${t(`outcome.${s.outcome}`)})`}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-ink-3">{t("card.reasonLabel")}</span>
            <input name="reason" maxLength={REASON_MAX} className={field} />
          </label>
          <button type="submit" className={secondary}>{t("card.move")}</button>
        </form>

        {me.isAdmin ? (
          <form action={assignDealOwner} className="mt-3 flex flex-col gap-2">
            <input type="hidden" name="deal" value={card.id} />
            <FilterFields filters={filters} />
            <label className="flex flex-col gap-1">
              <span className="text-ink-3">{t("card.owner")}</span>
              <select name="new_owner" className={field} defaultValue={card.ownerId ?? "none"}>
                <option value="none">{t("card.noOwner")}</option>
                {staff.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
              </select>
            </label>
            <button type="submit" className={secondary}>{t("card.setOwner")}</button>
          </form>
        ) : card.ownerId !== me.userId && (
          // Managers can only take a deal themselves (the database enforces it).
          <form action={assignDealOwner} className="mt-3">
            <input type="hidden" name="deal" value={card.id} />
            <input type="hidden" name="new_owner" value={me.userId} />
            <FilterFields filters={filters} />
            <button type="submit" className={secondary}>{t("card.take")}</button>
          </form>
        )}
      </details>
    </article>
  );
}
