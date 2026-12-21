// The bot list on an MCC quote (inside "What the client reads").
// Shows the bots in the order the client reads them, each marked Standard,
// Custom or Suggested (suggested ones wait for a person to approve them),
// with buttons to edit, approve, move and remove while the quote is a draft;
// below that, tick boxes for the standard bots not on the quote yet, and a
// small form for a custom bot. Every button is its own small form that calls
// src/lib/bots/actions.ts; the database checks the rules again.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { addCustomBot, addStandardBotsToQuote, changeQuoteBot, draftBotsFromChat, draftBotsFromNotes } from "@/lib/bots/actions";
import { botsLeft, overUsual, type MccPlan } from "@/lib/bots/rules";
import type { QuoteBot, StandardBot } from "@/lib/bots/queries";
import { Field, Pill, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";

type Props = {
  quoteId: string;
  plan: MccPlan; // which MCC plan the quote is for (null: none yet)
  bots: QuoteBot[];
  standard: StandardBot[]; // the active standard list
  editable: boolean; // a draft, and this person may edit it
  chatAt: string | null; // when the client last used the website chat (null: no chat)
};

export async function QuoteBots({ quoteId, plan, bots, standard, editable, chatAt }: Props) {
  const t = await getTranslations("agreements.team.layout.bots");
  const format = await getFormatter();
  const left = botsLeft(plan, bots.length);
  // Standard bots already on the quote are not offered again.
  const onQuote = new Set(bots.map((b) => b.standard_bot_id).filter(Boolean));
  const offer = standard.filter((s) => !onQuote.has(s.id));
  const tone = { standard: "neutral", custom: "neutral", suggested: "amber" } as const;

  // One small button form that changes a bot (do = save, approve, remove, up, down).
  const change = (bot: QuoteBot, what: string, label: string, aria?: string, disabled = false) => (
    <form action={changeQuoteBot}>
      <input type="hidden" name="quote" value={quoteId} />
      <input type="hidden" name="bot" value={bot.id} />
      <input type="hidden" name="do" value={what} />
      <button type="submit" disabled={disabled} aria-label={aria}
        className={what === "remove" ? "text-xs text-red hover:underline" : `${buttonSecondary} disabled:opacity-40`}>
        {label}
      </button>
    </form>
  );

  return (
    <div id="bots" className="rounded-xl border border-hair p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{t("title")}</h3>
        {plan && (
          <span className={`ml-auto font-mono text-xs ${plan === "starter" && left === 0 ? "text-amber" : "text-ink-3"}`}>
            {plan === "starter" ? t("starterCount", { count: bots.length }) : t("fullCount", { count: bots.length })}
          </span>
        )}
      </div>
      <p className="mt-1 text-xs text-ink-3">{t("intro")}</p>
      {overUsual(plan, bots.length) && <p className="mt-2 text-sm text-amber">{t("overUsual")}</p>}

      {/* The bots on the quote, in order. */}
      {bots.length === 0 ? <p className="mt-3 text-sm text-ink-3">{t("none")}</p> : (
        <ol className="mt-3 flex flex-col divide-y divide-hair">
          {bots.map((b, i) => (
            <li key={b.id} className="flex flex-col gap-2 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-ink-3">{String(i + 1).padStart(2, "0")}</span>
                {/* An approved AI suggestion is part of the proposal now: a calm
                    "AI suggested, approved" tag instead of the amber "Suggested". */}
                {b.source === "suggested" && b.approved
                  ? <Pill tone="neutral">{t("suggestedApproved")}</Pill>
                  : <Pill tone={tone[b.source]}>{t(b.source)}</Pill>}
                {/* A suggestion that matches a standard bot says so. */}
                {b.source === "suggested" && b.standard_bot_id && <Pill tone="neutral">{t("standard")}</Pill>}
                {!b.approved && <span className="text-xs text-amber">{t("suggestedHint")}</span>}
              </div>
              {editable ? (
                <div className="flex flex-wrap items-end gap-2">
                  <form action={changeQuoteBot} className="flex flex-1 flex-wrap items-end gap-2">
                    <input type="hidden" name="quote" value={quoteId} />
                    <input type="hidden" name="bot" value={b.id} />
                    <input type="hidden" name="do" value="save" />
                    <Field label={t("name")} className="w-48"><input name="name" required maxLength={120} defaultValue={b.name} className={input} /></Field>
                    <Field label={t("description")} className="min-w-56 flex-1"><input name="description" required maxLength={1000} defaultValue={b.description} className={input} /></Field>
                    <button type="submit" className={buttonSecondary}>{t("save")}</button>
                  </form>
                  {!b.approved && change(b, "approve", t("approve"))}
                  {change(b, "up", t("up"), t("upLabel", { name: b.name }), i === 0)}
                  {change(b, "down", t("down"), t("downLabel", { name: b.name }), i === bots.length - 1)}
                  {change(b, "remove", t("remove"))}
                </div>
              ) : (
                <p className="text-sm"><span className="font-medium">{b.name}</span><span className="text-ink-2">: {b.description}</span></p>
              )}
            </li>
          ))}
        </ol>
      )}

      {/* Part 3: the client's own website chat. Same AI and rules as the notes below. */}
      {editable && plan && chatAt && left !== 0 && (
        <form action={draftBotsFromChat} className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-blue/30 bg-blue/5 p-3">
          <input type="hidden" name="quote" value={quoteId} />
          <p className="min-w-0 flex-1 text-sm">
            <span className="font-medium text-blue">{t("chatTitle")}</span>{" "}
            <span className="text-xs text-ink-3">{t("chatIntro", { date: format.dateTime(new Date(chatAt), { dateStyle: "medium" }) })}</span>
          </p>
          <button type="submit" className={buttonPrimary}>{t("chatRun")}</button>
        </form>
      )}

      {/* Strategy Session notes: the AI proposes bots (all "suggested") and fills empty fields. */}
      {editable && plan && (
        <details className="mt-4 rounded-lg border border-blue/30 bg-blue/5 p-3">
          <summary className="cursor-pointer text-sm font-medium text-blue">{t("notesTitle")}</summary>
          <p className="mt-2 text-xs text-ink-3">{t("notesIntro")}</p>
          {left === 0 ? <p className="mt-2 text-sm text-amber">{t("starterFull")}</p> : (
            <form action={draftBotsFromNotes} className="mt-3 flex flex-col gap-3">
              <input type="hidden" name="quote" value={quoteId} />
              <Field label={t("notesFile")}>
                <input type="file" name="notes" accept=".txt,.md,.markdown,.docx,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className={input} />
              </Field>
              <Field label={t("notesPaste")}>
                <textarea name="pasted" rows={4} maxLength={60000} className={`${input} resize-y`} />
              </Field>
              <button type="submit" className={`${buttonPrimary} self-start`}>{t("notesRun")}</button>
            </form>
          )}
        </details>
      )}

      {editable && (
        <div className="mt-4 grid gap-4 border-t border-hair pt-4 lg:grid-cols-2">
          {/* Tick standard bots to add them (all in one go). */}
          <div>
            <p className="flex items-center gap-2 text-sm font-medium">
              {t("pickTitle")}
              <Link href="/team/settings#bots" className="ml-auto text-xs font-normal text-blue hover:underline">{t("settingsLink")}</Link>
            </p>
            {standard.length === 0 ? <p className="mt-2 text-sm text-ink-3">{t("pickEmpty")}</p>
              : offer.length === 0 ? <p className="mt-2 text-sm text-ink-3">{t("pickAll")}</p>
              : left === 0 ? <p className="mt-2 text-sm text-amber">{t("starterFull")}</p> : (
                <form action={addStandardBotsToQuote} className="mt-2 flex flex-col gap-2">
                  <input type="hidden" name="quote" value={quoteId} />
                  <ul className="flex max-h-72 flex-col gap-1.5 overflow-auto">
                    {offer.map((s) => (
                      <li key={s.id}>
                        <label className="flex items-start gap-2 text-sm">
                          <input type="checkbox" name="standard" value={s.id} className="mt-1" />
                          <span><span className="font-medium">{s.name}</span><span className="text-ink-2">: {s.description}</span></span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <button type="submit" className={`${buttonPrimary} self-start`}>{t("pickAdd")}</button>
                </form>
              )}
          </div>
          {/* A bot that isn't on the standard list. */}
          <div>
            <p className="text-sm font-medium">{t("customTitle")}</p>
            {left === 0 ? <p className="mt-2 text-sm text-amber">{t("starterFull")}</p> : (
              <form action={addCustomBot} className="mt-2 flex flex-col gap-2">
                <input type="hidden" name="quote" value={quoteId} />
                <Field label={t("name")}><input name="name" required maxLength={120} className={input} /></Field>
                <Field label={t("description")}><input name="description" required maxLength={1000} className={input} /></Field>
                <button type="submit" className={`${buttonSecondary} self-start`}>{t("customAdd")}</button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
