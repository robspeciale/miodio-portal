// The session host's brief on a lead's page (/team/leads/[orgId]): the
// newest version the AI (or the template) wrote, with its version and model,
// read-only, and the staff notes beside it with a form to add one. Staff
// cannot edit the AI's text: their own words go in the notes.
// The lead never sees any of this (the database shows briefs and notes only
// to the team on that lead).
import { getFormatter, getTranslations } from "next-intl/server";
import { getLeadBrief } from "@/lib/intake/queries";
import { addBriefNoteAction, type IntakeNotice } from "@/lib/intake/actions";
import { dollars, stamp } from "@/lib/team/format";
import { Empty, Field, Panel, Pill, buttonPrimary, input } from "@/components/team/parts";

const NOTICES: IntakeNotice[] = ["noteAdded", "notAllowed", "invalid", "generic"];

export async function LeadBriefPanel({ orgId, notice }: { orgId: string; notice?: string }) {
  const t = await getTranslations("intake.brief");
  const format = await getFormatter();
  const { brief, notes } = await getLeadBrief(orgId);
  const shown = NOTICES.find((n) => n === notice);
  const b = brief?.brief;
  const money = (cents: number | null) => (cents === null ? null : dollars(format, Math.round(cents / 100)));

  // One titled list, left out when empty.
  const list = (title: string, items: string[] | undefined) =>
    items && items.length > 0 ? (
      <div>
        <h3 className="mb-1.5 font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">{title}</h3>
        <ul className="list-disc pl-5 text-sm">{items.map((s, i) => <li key={i}>{s}</li>)}</ul>
      </div>
    ) : null;

  return (
    <Panel title={t("title")} id="brief"
      pill={brief ? <Pill tone={b?.source === "ai" ? "blue" : "neutral"}>{t("version", { version: brief.version })}</Pill> : undefined}>
      {shown && (
        <p role={shown === "noteAdded" ? "status" : "alert"} className="mb-4 rounded-xl border border-hair bg-surface-2 px-3 py-2 text-sm">
          {t(`notices.${shown}`)}
        </p>
      )}
      {!brief || !b ? <Empty>{t("none")}</Empty> : (
        <div className="flex flex-col gap-4">
          <p className="font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
            {b.source === "ai"
              ? t("writtenBy", { model: brief.model, prompt: brief.promptVersion, date: stamp(format, brief.createdAt) })
              : t("template", { date: stamp(format, brief.createdAt) })}
          </p>
          {b.recommended.length > 0 && (
            <div>
              <h3 className="mb-1.5 font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">{t("recommended")}</h3>
              <ul className="flex flex-col gap-2">
                {b.recommended.map((r) => (
                  <li key={r.offer} className="rounded-xl border border-hair bg-surface-2 px-3 py-2.5 text-sm">
                    <p className="font-medium">{r.name}</p>
                    {r.description && <p className="text-ink-3">{r.description}</p>}
                    {r.reason && <p className="mt-0.5 text-ink-2">{r.reason}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {list(t("alternatives"), [...b.alternatives.map((a) => (a.reason ? `${a.name}: ${a.reason}` : a.name)), ...b.alternative_ideas])}
          {list(t("painPoints"), b.pain_points.map((p) => `“${p}”`))}
          {list(t("tools"), b.tools)}
          {list(t("questions"), b.questions)}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-ink-3">{t("budget")}</dt>
            <dd>{b.budget
              ? (b.budget.high_cents === null ? t("budgetOver", { low: money(b.budget.low_cents) ?? "-" })
                : t("budgetRange", { low: money(b.budget.low_cents) ?? "-", high: money(b.budget.high_cents) ?? "-" }))
              : t("unknown")}</dd>
            <dt className="text-ink-3">{t("contact")}</dt>
            <dd>{[b.contact.name, b.contact.email, b.contact.company].filter(Boolean).join(" · ") || t("unknown")}</dd>
            <dt className="text-ink-3">{t("chat")}</dt>
            <dd>{t(`modes.${b.chat_mode}`)}</dd>
          </dl>
          {b.ai_read && (
            <div>
              <h3 className="mb-1.5 font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">{t("aiRead")}</h3>
              <p className="whitespace-pre-line text-sm">{b.ai_read}</p>
            </div>
          )}
        </div>
      )}

      <div className="mt-6 border-t border-hair pt-4">
        <h3 className="mb-2 font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">{t("notes.title")}</h3>
        <form action={addBriefNoteAction} className="mb-4 flex flex-col gap-2">
          <input type="hidden" name="org" value={orgId} />
          <input type="hidden" name="brief" value={brief?.id ?? ""} />
          <Field label={t("notes.label")}>
            <textarea name="body" required maxLength={5000} rows={3} className={input} placeholder={t("notes.placeholder")} />
          </Field>
          <div><button type="submit" className={buttonPrimary}>{t("notes.add")}</button></div>
        </form>
        {notes.length === 0 ? <Empty>{t("notes.none")}</Empty> : (
          <ul className="flex flex-col gap-3">
            {notes.map((n) => (
              <li key={n.id}>
                <p className="font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                  {stamp(format, n.createdAt)}{n.authorName ? ` · ${n.authorName}` : ""}
                  {n.briefVersion ? ` · ${t("version", { version: n.briefVersion })}` : ""}
                </p>
                <p className="mt-0.5 whitespace-pre-line text-sm">{n.body}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
