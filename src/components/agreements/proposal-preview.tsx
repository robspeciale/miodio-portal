"use client";
// The client's proposal page (/o/<code>), drawn inside the team's proposal
// screen so the team can see exactly what the signer will read.
//   * It copies the layout and wording of src/app/o/[code]/page.tsx (the same
//     "proposal" texts), without the signing and paying parts.
//   * `highlight` outlines the part the team is editing right now.
//   * `onPick` makes each part clickable: clicking it jumps to its fields.
//   * `device` draws it at computer width or inside a phone-sized frame.
// It only draws what it is given; the workspace feeds it the live values.
import type { KeyboardEvent, ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { formatCents } from "@/lib/agreements/money";
import { Logo } from "@/components/logo";

// One line of the quote, as the client sees it.
export type PreviewLine = { id: string; name: string; description: string | null; quantity: number; unitCents: number | null; items?: { name: string; cents: number }[] | null }; // items: the price of each part

// Everything the preview shows. Text fields are null when blank.
export type PreviewData = {
  number: string; // "MD-1002"
  title: string;
  preparedFor: string | null; // the client's legal company name
  validUntil: string | null; // YYYY-MM-DD
  isTest: boolean;
  purpose: string | null;
  scope: string | null;
  deliverables: string | null;
  notIncluded: string | null;
  timeline: string | null;
  lines: PreviewLine[];
  totalCents: number;
  depositPercent: number;
  allowPayInFull: boolean;
};

// The parts of the page that can light up or be clicked.
export type PreviewPart = "head" | "purpose" | "scope" | "deliverables" | "notIncluded" | "timeline" | "price";
export type PreviewDevice = "desktop" | "phone";

export function ProposalPreview({ data, highlight = null, onPick, device = "desktop" }: {
  data: PreviewData;
  highlight?: PreviewPart | null;
  onPick?: (part: PreviewPart) => void;
  device?: PreviewDevice;
}) {
  const t = useTranslations("proposal");
  const tl = useTranslations("agreements.lines");
  const td = useTranslations("agreements.team.layout");
  const format = useFormatter();
  const deposit = Math.round((data.totalCents * data.depositPercent) / 100);

  // A part of the page: outlined while it is being edited, clickable when onPick is given.
  const part = (key: PreviewPart, children: ReactNode, look = "") => {
    const lit = highlight === key;
    const pick = onPick ? () => onPick(key) : undefined;
    const onKey = (e: KeyboardEvent) => { if (pick && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pick(); } };
    return (
      <div
        key={key}
        role={pick ? "button" : undefined}
        tabIndex={pick ? 0 : undefined}
        onClick={pick}
        onKeyDown={pick ? onKey : undefined}
        aria-label={pick ? td("jumpTo") : undefined}
        className={`relative rounded-2xl ${look} ${lit ? "outline-2 outline-offset-4 outline-blue" : ""} ${pick ? "hover:outline-1 hover:outline-offset-4 hover:outline-ice/50" : ""}`}
      >
        {lit && <span className="absolute -top-3 right-3 rounded bg-blue px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-white">{td("editing")}</span>}
        {children}
      </div>
    );
  };
  // A text card (purpose, scope...), left out when blank, like the client page.
  const card = "rounded-2xl border border-hair bg-surface p-5";
  const text = (key: PreviewPart, title: string, body: string | null) =>
    body?.trim() ? part(key, <><h2 className="mb-2 font-display text-base font-semibold">{title}</h2><p className="whitespace-pre-wrap text-ink-2">{body}</p></>, card) : null;

  // Deliverables, drawn like the signed PDF: two or more become a numbered
  // two-column card grid, and "Name: what it does" puts the name in bold
  // with the description under it. One deliverable stays plain text.
  const deliverables = (body: string | null) => {
    const items = (body ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    if (items.length < 2) return text("deliverables", t("deliverables"), body);
    return part("deliverables", (
      <>
        <h2 className="mb-3 font-display text-base font-semibold">{t("deliverables")}</h2>
        <ol className={`grid gap-3 ${device === "phone" ? "" : "sm:grid-cols-2"}`}>
          {items.map((item, i) => {
            const at = item.indexOf(":");
            const name = at > 0 ? item.slice(0, at).trim() : null;
            const what = at > 0 ? item.slice(at + 1).trim() : item;
            return (
              <li key={i} className="flex gap-3 rounded-xl border border-hair bg-surface-2 p-3">
                <span className="font-mono text-xs text-ice">{String(i + 1).padStart(2, "0")}</span>
                <span>{name && <b className="block font-semibold">{name}</b>}<span className="text-ink-2">{what}</span></span>
              </li>
            );
          })}
        </ol>
      </>
    ), card);
  };

  const page = (
    <div className={`flex flex-col gap-5 ${device === "phone" ? "px-4 py-6 text-sm" : "px-6 py-8"}`}>
      <header className="flex items-center justify-between"><Logo /></header>
      {part("head", (
        <div className="flex flex-col gap-1">
          <p className="text-sm text-ink-3">{t("eyebrow")} {data.number}</p>
          <h1 className={`font-display font-semibold tracking-tight ${device === "phone" ? "text-xl" : "text-2xl"}`}>{data.title}</h1>
          {data.preparedFor && <p className="text-ink-2">{t("preparedFor", { name: data.preparedFor })}</p>}
          {data.validUntil && (
            <p className="text-sm text-ink-2">
              {t("validUntil", { date: format.dateTime(new Date(`${data.validUntil}T00:00:00Z`), { dateStyle: "long", timeZone: "UTC" }) })}
            </p>
          )}
          {data.isTest && <p className="text-sm font-medium text-amber">{t("testNote")}</p>}
        </div>
      ))}
      {text("purpose", t("purpose"), data.purpose)}
      {text("scope", t("scope"), data.scope)}
      {text("timeline", t("timeline"), data.timeline)}
      {/* Like the client's page: what they get and don't get, then the price. */}
      {deliverables(data.deliverables)}
      {text("notIncluded", t("notIncluded"), data.notIncluded)}
      {part("price", (
        <>
          <h2 className="mb-2 font-display text-base font-semibold">{t("price")}</h2>
          {/* The same columns as the client's page (LinesTable): item, qty, unit price, amount. */}
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-ink-3">
              <tr><th className="py-2 pr-3 font-normal">{tl("item")}</th><th className="py-2 pr-3 font-normal">{tl("quantity")}</th>
                <th className="py-2 pr-3 text-right font-normal">{tl("unit")}</th><th className="py-2 text-right font-normal">{tl("amount")}</th></tr>
            </thead>
            <tbody>
              {data.lines.map((l) => (
                <tr key={l.id} className="border-t border-hair align-top">
                  <td className="py-2 pr-3">
                    <span className="font-medium">{l.name}</span>
                    {l.description && <span className="block text-ink-2">{l.description}</span>}
                    {l.items?.map((i) => <span key={i.name} className="flex justify-between gap-3 text-xs text-ink-2"><span>{i.name}</span><span className="font-mono">{formatCents(i.cents)}</span></span>)}
                  </td>
                  <td className="py-2 pr-3 font-mono">{l.quantity}</td>
                  <td className="py-2 pr-3 text-right font-mono">{l.unitCents === null ? tl("toBePriced") : formatCents(l.unitCents)}</td>
                  <td className="py-2 text-right font-mono">{l.unitCents === null ? "–" : formatCents(l.unitCents * l.quantity)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-hair"><td colSpan={3} className="py-2 pr-3 text-right">{tl("total")}</td>
                <td className="py-2 text-right font-mono font-semibold">{formatCents(data.totalCents)}</td></tr>
              <tr><td colSpan={3} className="py-1 pr-3 text-right text-ink-2">{tl("deposit", { percent: data.depositPercent })}</td>
                <td className="py-1 text-right font-mono text-ink-2">{formatCents(deposit)}</td></tr>
            </tfoot>
          </table>
          </div>
          {data.allowPayInFull && <p className="mt-3 text-sm text-ink-2">{t("payInFull")}</p>}
        </>
      ), card)}
      {/* Where the signing steps start on the real page (switched off here). */}
      <p className="rounded-2xl border border-dashed border-hair p-4 text-center text-sm text-ink-3">{td("signingHere")}</p>
    </div>
  );

  // The phone frame is a fixed 390px wide, like a typical phone.
  return device === "phone"
    ? <div className="mx-auto w-[390px] max-w-full rounded-[2rem] border border-hair bg-bg p-2 shadow-lg shadow-black/30"><div className="overflow-hidden rounded-[1.6rem] border border-hair">{page}</div></div>
    : <div className="overflow-hidden rounded-2xl border border-hair bg-bg">{page}</div>;
}
