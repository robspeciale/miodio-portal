"use client";
// The "Order something new" page in the browser: the AI chat, the price list
// and the order they both fill in. The page adds the order up with the same
// rules as the server (src/lib/orders/order.ts), so the total moves while they
// pick; the server checks all of it again before anything is placed.
import { useRef, useState, useTransition, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AiNotice, AiSavedLabel } from "@/components/assistant/ai-notice";
import type { Locale } from "@/i18n/locales";
import { orderCard } from "@/lib/orders/card";
import { botsReady, checkOrder, type BotOption, type OrderDraft, type OrderOffer, type OrderView } from "@/lib/orders/order";
import { placePortalOrder, sendOrderChat } from "@/lib/orders/portal-actions";
import type { OrderSettings } from "@/lib/orders/settings";
import { TalkToPerson } from "./talk-to-person";
import { Box, field, outline, primary, useMoney } from "./ui";

type Line = { role: "user" | "assistant"; text: string };
type Details = { name: string; title: string; company: string; entity: string; address: string };
const EMPTY: OrderDraft = { lines: [], unlisted: [], checks: [], bots: [] };
const GROUPS = ["command_center", "ai_fibers", "custom_software", "support"] as const;

export function OrderDesk({ offers, bots, settings, owned, agreed, chat, details, children }: {
  offers: OrderOffer[]; // the price list, without the care plans
  bots: BotOption[]; // the standard bots to pick from
  settings: OrderSettings;
  owned: string[];
  agreed: boolean; // to the AI notice
  chat: { id: string; lines: Line[]; order: OrderDraft | null } | null; // the chat they were in
  details: Details; // what we already know for the agreement
  children?: ReactNode; // the care plans, under the price list
}) {
  const t = useTranslations("orderNew");
  const money = useMoney();
  const [chatId, setChatId] = useState(chat?.id ?? null);
  const [lines, setLines] = useState<Line[]>(chat?.lines ?? []);
  const [paused, setPaused] = useState(false);
  const [draft, setDraft] = useState<OrderDraft>(chat?.order ?? EMPTY);
  // The chat this order came from: what the AI noticed there stays with it.
  const [orderChat, setOrderChat] = useState(chat?.order ? chat.id : null);
  const [fromAi, setFromAi] = useState(JSON.stringify(chat?.order ?? null)); // the last order the AI sent
  const view = checkOrder(draft, { offers, bots }, owned, settings.limitCents);
  const card = orderCard(view, settings);

  const setCount = (key: string, quantity: number) => setDraft((d) => ({
    ...d,
    lines: quantity < 1 ? d.lines.filter((l) => l.offer !== key)
      : d.lines.some((l) => l.offer === key) ? d.lines.map((l) => (l.offer === key ? { ...l, quantity } : l))
      : [...d.lines, { offer: key, quantity }],
  }));
  const clear = () => { setDraft(EMPTY); setOrderChat(null); };

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-6">
      <Chat agreed={agreed} lines={lines} paused={paused} hasOrder={view.lines.length > 0 || view.unlisted.length > 0}
        onNew={() => { setChatId(null); setLines([]); setPaused(false); clear(); setFromAi("null"); }}
        send={async (text) => {
          setLines((l) => [...l, { role: "user", text }]);
          const r = await sendOrderChat(chatId, text);
          if (r.status === "paused") { setChatId(r.sessionId); setPaused(true); return null; }
          if (r.status !== "ok") { setLines((l) => l.slice(0, -1)); return r.status; }
          setChatId(r.sessionId);
          setLines((l) => [...l, { role: "assistant", text: r.reply }]);
          // Only a NEW order replaces what they picked themselves meanwhile.
          const now = JSON.stringify(r.order);
          if (r.order && now !== fromAi) { setDraft(r.order); setOrderChat(r.sessionId); setFromAi(now); }
          return null;
        }} />

      {/* On a phone the order comes right after the chat; on a wide screen it stays in view. */}
      <div className="flex flex-col gap-5 lg:sticky lg:top-6 lg:row-span-2 lg:gap-6">
        <Box title={t("order.title")} id="your-order">
          {!view.lines.length && !view.unlisted.length ? <p className="text-ink-2">{t("order.empty")}</p> : (
            <>
              <ul className="flex flex-col divide-y divide-hair" data-testid="order-lines">
                {card.lines.map((l) => (
                  <li key={l.offer} className="flex items-start gap-3 py-2.5">
                    <span className="min-w-0 flex-1">{l.quantity > 1 && `${l.quantity} x `}{l.name}
                      {l.foundingNote && <span className="block text-sm text-ink-2">{l.foundingNote}</span>}</span>
                    <span className="tabular-nums">{money(l.totalCents)}</span>
                    <Remove label={t("order.remove", { name: l.name })} onClick={() => setCount(l.offer, 0)} />
                  </li>
                ))}
                {card.unlisted.map((u) => (
                  <li key={u} className="flex items-start gap-3 py-2.5">
                    <span className="min-w-0 flex-1 break-words">{u}</span>
                    <span className="text-sm text-ink-3">{t("order.toPrice")}</span>
                    <Remove label={t("order.remove", { name: u })} onClick={() => setDraft((d) => ({ ...d, unlisted: d.unlisted.filter((x) => x !== u) }))} />
                  </li>
                ))}
              </ul>
              {view.bots && card.needsPrice.length === 0 && (
                <Bots bots={view.bots} set={(name, on) => setDraft((d) => ({ ...d, bots: on ? [...d.bots, name] : d.bots.filter((b) => b !== name) }))} />
              )}
              {card.needsPrice.length ? (
                <div className="mt-3 rounded-2xl border border-amber/40 bg-amber/10 p-4 text-sm">
                  <p className="font-medium">{t("order.needsPrice")}</p>
                  <ul className="mt-1 flex flex-col gap-1 text-ink-2">{card.needsPrice.map((r) => <li key={r}>{r}</li>)}</ul>
                </div>
              ) : (
                <div className="mt-3 border-t border-hair pt-3">
                  <p className="flex items-baseline justify-between font-display text-xl font-semibold"><span>{t("order.total")}</span><span data-testid="order-total">{money(card.totalCents)}</span></p>
                  <p className="mt-1 text-sm text-ink-2">{t("order.half", { half: money(card.depositCents) })}</p>
                  <ul className="mt-3 flex flex-col gap-1 text-sm text-ink-2">{card.delivery.map((d) => <li key={d}>{d}</li>)}</ul>
                </div>
              )}
              <Place key={JSON.stringify(draft)} needsPrice={card.needsPrice.length > 0} ready={botsReady(view)} details={details} onSent={clear} onClear={clear}
                place={(d) => placePortalOrder({ sessionId: orderChat, lines: draft.lines, unlisted: draft.unlisted, bots: draft.bots, totalCents: view.totalCents, ...d })} />
            </>
          )}
        </Box>
        <TalkToPerson chatId={chatId} hasChat={lines.length > 0} />
      </div>

      <div className="flex min-w-0 flex-col gap-5 lg:gap-6">
        <Box title={t("list.title")}>
          <p className="mb-4 text-ink-2">{t("list.intro")}</p>
          {GROUPS.map((group) => {
            const items = offers.filter((o) => o.group === group);
            return items.length > 0 && (
              <section key={group} className="mb-6">
                <h3 className="mb-1 font-medium">{t(`list.groups.${group}`)}</h3>
                <ul className="flex flex-col divide-y divide-hair">
                  {items.map((o) => {
                    const count = draft.lines.find((l) => l.offer === o.key)?.quantity ?? 0;
                    return (
                      <li key={o.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                        <span className="min-w-0 flex-1 basis-56">
                          <span className="block">{o.name}</span>
                          <span className="block text-sm text-ink-2">{o.description}</span>
                          {o.foundingNote && <span className="block text-sm text-ink-2">{o.foundingNote}</span>}
                          {o.spec ? (
                            <details className="mt-1 text-sm">
                              <summary className="cursor-pointer text-blue hover:underline">{t("list.included")}</summary>
                              <ul className="mt-2 list-disc space-y-1 pl-5 text-ink-2">{o.spec.included.map((line) => <li key={line}>{line}</li>)}</ul>
                            </details>
                          ) : <span className="mt-1 block text-sm text-ink-3">{t("list.teamFirst")}</span>}
                        </span>
                        <span className="tabular-nums">{money(o.unitCents)}{o.max > 1 && <span className="text-sm text-ink-3"> {t("list.each")}</span>}</span>
                        <span className="flex items-center gap-1">
                          <Step sign="−" label={t("list.less", { name: o.name })} disabled={count === 0} onClick={() => setCount(o.key, count - 1)} />
                          <span aria-live="polite" className="w-7 text-center tabular-nums">{count}</span>
                          <Step sign="+" label={t("list.more", { name: o.name })} disabled={count >= o.max} onClick={() => setCount(o.key, count + 1)} />
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
          <Other add={(text) => setDraft((d) => ({ ...d, unlisted: [...new Set([...d.unlisted, text])].slice(0, 5) }))} />
          {(view.lines.length > 0 || view.unlisted.length > 0) && (
            <a href="#your-order" className="mt-4 inline-block font-medium text-blue hover:underline lg:hidden">{t("chat.see")}</a>
          )}
        </Box>
        {children}
      </div>
    </div>
  );
}

const Remove = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" aria-label={label} onClick={onClick} className="-my-1 grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-ink-3 hover:bg-ink/5 hover:text-ink">
    <span aria-hidden="true">×</span>
  </button>
);
const Step = ({ sign, label, disabled, onClick }: { sign: string; label: string; disabled: boolean; onClick: () => void }) => (
  <button type="button" aria-label={label} disabled={disabled} onClick={onClick}
    className="grid size-11 cursor-pointer place-items-center rounded-full border border-hair text-lg hover:border-ink-3 disabled:cursor-default disabled:opacity-40 sm:size-9">
    <span aria-hidden="true">{sign}</span>
  </button>
);

// Something the price list doesn't have: the team prices it first.
function Other({ add }: { add: (text: string) => void }) {
  const t = useTranslations("orderNew.list");
  const [text, setText] = useState("");
  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { add(text.replace(/\s+/g, " ").trim()); setText(""); } }}>
      <label className="flex flex-col gap-2"><span className="font-medium">{t("other")}</span>
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={120} placeholder={t("otherPlaceholder")} className={field} /></label>
      <div><button type="submit" className={outline}>{t("add")}</button></div>
    </form>
  );
}

function Chat({ agreed, lines, paused, hasOrder, send, onNew }: {
  agreed: boolean; lines: Line[]; paused: boolean; hasOrder: boolean;
  send: (text: string) => Promise<string | null>; // null: fine; otherwise which error
  onNew: () => void;
}) {
  const t = useTranslations("orderNew");
  const tn = useTranslations("assistant.notice");
  const locale = useLocale() as Locale;
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, run] = useTransition();
  const end = useRef<HTMLLIElement>(null);
  const submit = () => {
    const message = text.trim();
    if (!message || busy) return;
    setText(""); setError(null);
    run(async () => {
      const problem = await send(message).catch(() => "failed");
      if (problem) { setText(message); setError(problem); }
      end.current?.scrollIntoView({ block: "nearest" });
    });
  };
  return (
    <Box title={t("chat.title")} right={lines.length > 0 && !busy && (
      <button type="button" onClick={onNew} className="ml-auto cursor-pointer text-sm font-medium text-blue hover:underline">{t("chat.new")}</button>
    )}>
      <p className="mb-3 text-ink-2">{t("chat.intro")}</p>
      {agreed && <AiSavedLabel locale={locale} />}
      {lines.length > 0 && (
        <ol role="log" tabIndex={0} aria-label={t("chat.title")} className="mt-4 flex max-h-[60vh] flex-col gap-3 overflow-y-auto pr-1">
          {lines.map((e, i) => (
            <li key={i} ref={i === lines.length - 1 ? end : undefined} className={`max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 ${e.role === "user" ? "self-end bg-blue text-white" : "self-start border border-hair bg-surface-2"}`}>
              <span className="sr-only">{e.role === "user" ? t("chat.you") : t("chat.ai")}: </span>{e.text}
            </li>
          ))}
          {busy && <li className="self-start px-4 text-ink-3">{t("chat.thinking")}</li>}
        </ol>
      )}
      {/* Nothing goes to the AI before they agree to the notice. After "Not now"
          they pick from the price list, or talk to a person beside the chat. */}
      {!agreed ? <div className="mt-4"><AiNotice locale={locale} declined={tn("declinedOrder")}>{null}</AiNotice></div> : paused ? <p role="status" className="mt-4 rounded-2xl border border-hair bg-surface-2 p-4 text-ink-2">{t("chat.paused")}</p> : (
        <form className="mt-4 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={2000} aria-label={t("chat.label")}
            placeholder={lines.length ? undefined : t("chat.placeholder")} className={field}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
          {error && <p role="alert" className="text-sm text-red">{t(`errors.${error}` as "errors.failed")}</p>}
          <div className="flex flex-wrap items-center gap-4">
            <button type="submit" disabled={busy} className={primary}>{busy ? t("chat.thinking") : t("chat.send")}</button>
            {hasOrder && <a href="#your-order" className="font-medium text-blue hover:underline lg:hidden">{t("chat.see")}</a>}
          </div>
        </form>
      )}
    </Box>
  );
}

// A Command Center: which bots, by name. The proposal lists them.
function Bots({ bots, set }: { bots: NonNullable<OrderView["bots"]>; set: (name: string, on: boolean) => void }) {
  const t = useTranslations("orderNew.bots");
  const chosen = new Set(bots.chosen.map((b) => b.name));
  const full = chosen.size >= bots.max;
  return (
    <fieldset className="mt-3 border-t border-hair pt-3" data-testid="bots">
      <legend className="float-left mb-1 w-full font-medium">{t("title")}</legend>
      <p className="clear-both text-sm text-ink-2">{t("hint", { max: bots.max, count: chosen.size })}</p>
      <div className="mt-2 flex max-h-72 flex-col gap-2 overflow-y-auto pr-1">
        {bots.options.map((b) => (
          <label key={b.name} className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={chosen.has(b.name)} disabled={full && !chosen.has(b.name)} onChange={(e) => set(b.name, e.target.checked)} />
            <span><span className="block">{b.name}</span><span className="block text-ink-2">{b.description}</span></span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// The last step here: who signs. Then the agreement page takes over (/o/<code>).
function Place({ needsPrice, ready, details, place, onSent, onClear }: {
  needsPrice: boolean; ready: boolean; details: Details;
  place: (d: Details) => ReturnType<typeof placePortalOrder>;
  onSent: () => void; onClear: () => void;
}) {
  const t = useTranslations("orderNew");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [d, setD] = useState(details);
  const [note, setNote] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, run] = useTransition();
  const input = (key: keyof Details, label: string, max: number, auto: string, placeholder?: string) => (
    <label className="flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{label}</span>
      <input name={key} required value={d[key]} maxLength={max} autoComplete={auto} placeholder={placeholder} lang={locale}
        onChange={(e) => setD((old) => ({ ...old, [key]: e.target.value }))} className={field} /></label>
  );
  if (sent) return (
    <div className="mt-4">
      <p role="status" className="text-ink-2">{t("order.sent")}</p>
      <button type="button" onClick={onSent} className={`mt-3 ${outline}`}>{t("order.clear")}</button>
    </div>
  );
  if (!open && !needsPrice) return (
    <div className="mt-5 flex flex-wrap items-center gap-4">
      <button type="button" disabled={!ready} onClick={() => setOpen(true)} className={primary}>{t("order.review")}</button>
      <button type="button" onClick={onClear} className="cursor-pointer text-sm text-ink-2 hover:underline">{t("order.clear")}</button>
      {!ready && <p className="basis-full text-sm text-ink-2">{t("bots.needed")}</p>}
    </div>
  );
  return (
    <form className="mt-5 flex flex-col gap-3 border-t border-hair pt-4" onSubmit={(e) => {
      e.preventDefault(); setNote(null);
      run(async () => {
        const r = await place(d).catch(() => ({ status: "failed" as const }));
        if (r.status === "sign") { window.location.assign(r.url); return; }
        if (r.status === "needs_price") setSent(true);
        else setNote(r.status === "changed" ? t("order.changed") : t(`errors.${r.status}`));
      });
    }}>
      {needsPrice ? <p className="text-sm text-ink-2">{t("order.sendIntro")}</p> : (
        <><p className="font-medium">{t("order.details")}</p><p className="text-sm text-ink-2">{t("order.detailsHint")}</p></>
      )}
      {input("name", t("order.name"), 100, "name")}
      {!needsPrice && <>
        {input("title", t("order.jobTitle"), 100, "organization-title")}
        {input("company", t("order.company"), 200, "organization")}
        {input("entity", t("order.entity"), 100, "off", t("order.entityPlaceholder"))}
        {input("address", t("order.address"), 300, "street-address")}
      </>}
      {note && <p role="alert" className="text-sm text-red">{note}</p>}
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={busy} className={primary}>{busy ? t("order.sending") : needsPrice ? t("order.send") : t("order.review")}</button>
        <button type="button" onClick={onClear} className="cursor-pointer text-sm text-ink-2 hover:underline">{t("order.clear")}</button>
      </div>
    </form>
  );
}
