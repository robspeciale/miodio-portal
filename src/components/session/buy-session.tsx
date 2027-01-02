"use client";
// The purchase itself: where, who, bank or card, the preparation pop-up, the
// time (by card) and the terms. Then Stripe's page.
import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Box, field, outline, primary, useMoney } from "@/components/orders/ui";
import { cardCents } from "@/lib/billing/card-fee";
import { paySession } from "@/lib/session-orders/actions";
import { SESSION_TERMS, type Method } from "@/lib/session-orders/order";
import { lengthWords } from "@/lib/session-orders/prep";
import type { OpenView } from "@/lib/session-orders/view";
import { TimePicker, useZone } from "./pick-time";
import { PrepDialog } from "./prep-dialog";

// One choice of two: a box with a round mark, its price and a line below.
function Choice({ name, checked, onPick, title, price, hint }: { name: string; checked: boolean; onPick: () => void; title: string; price: string; hint: string }) {
  return (
    <label className={`flex cursor-pointer gap-3 rounded-2xl border p-4 ${checked ? "border-blue" : "border-hair hover:border-ink-3"}`}>
      <input type="radio" name={name} checked={checked} onChange={onPick} className="mt-1 size-4 shrink-0 accent-blue" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap justify-between gap-x-4 font-medium"><span>{title}</span><span>{price}</span></span>
        <span className="mt-1 block text-sm text-ink-2">{hint}</span>
      </span>
    </label>
  );
}

export function BuySession({ code, view }: { code: string; view: OpenView }) {
  const t = useTranslations("session");
  const money = useMoney();
  const zone = useZone();
  const dialog = useRef<HTMLDialogElement>(null);
  const [place, setPlace] = useState(view.start.place);
  const [address, setAddress] = useState(view.start.address);
  const [name, setName] = useState(view.start.name);
  const [email, setEmail] = useState(view.start.email);
  const [method, setMethod] = useState<Method | null>(null);
  const [time, setTime] = useState(view.start.time ?? "");
  const [agreed, setAgreed] = useState(false);
  const [ready, setReady] = useState(view.prepDone);
  const [note, setNote] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [busy, run] = useTransition();

  const times = view.times[place];
  const base = view.prices[place];
  const total = method === "card" ? cardCents(base) : base;
  const prepared = ready || view.hasCall;
  const noTime = method === "card" && times.length === 0;
  const readFirst = () => dialog.current?.showModal();

  const pay = () => run(async () => {
    const r = await paySession(code, {
      place, address, name, email, timeZone: zone ?? "", method: method ?? "", start: method === "card" ? time : null, totalCents: total, agreed,
    }).catch(() => ({ status: "failed" as const }));
    if (r.status === "pay") { setLeaving(true); window.location.assign(r.url); return; }
    if (r.status === "taken") setTime("");
    if (r.status === "prep") readFirst();
    setNote(t(`errors.${r.status}`));
  });

  return (
    <>
      <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); setNote(null); if (prepared) pay(); else readFirst(); }}>
        <Box title={t("form.where")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Choice name="place" checked={place === "remote"} onPick={() => setPlace("remote")} title={t("form.remote")} price={money(view.prices.remote)}
              hint={t("form.remoteHint", { length: lengthWords(view.minutes.remote) })} />
            <Choice name="place" checked={place === "onsite"} onPick={() => setPlace("onsite")} title={t("form.onsite")} price={money(view.prices.onsite)}
              hint={t("form.onsiteHint", { length: lengthWords(view.minutes.onsite), travel: money(view.travelCents) })} />
          </div>
          {place === "onsite" && (
            <label className="mt-4 flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t("form.address")}</span>
              <input required minLength={5} maxLength={300} autoComplete="street-address" value={address} onChange={(e) => setAddress(e.target.value)} className={field} /></label>
          )}
        </Box>
        <Box title={t("form.who")}>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t("form.name")}</span>
              <input required maxLength={100} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={field} /></label>
            <label className="flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t("form.email")}</span>
              <input required type="email" maxLength={320} autoComplete="email" readOnly={view.emailLocked} value={email} onChange={(e) => setEmail(e.target.value)} className={`${field} read-only:text-ink-3`} />
              {view.emailLocked && <span className="text-ink-3">{t("form.emailLocked")}</span>}</label>
          </div>
        </Box>
        {!view.hasCall && (
          <Box title={t("form.prep")}>
            <p role="status" className={ready ? "text-ink" : "text-ink-2"}>{t(ready ? "form.prepDone" : "form.prepNeeded")}</p>
            <p className="mt-4"><button type="button" onClick={readFirst} className={outline}>{t(ready ? "form.prepAgain" : "form.prepOpen")}</button></p>
          </Box>
        )}
        <Box title={t("form.how")}>
          <div className="grid gap-3">
            <Choice name="method" checked={method === "bank"} onPick={() => setMethod("bank")} title={t("form.bank")} price={money(base)} hint={view.bankNote} />
            <Choice name="method" checked={method === "card"} onPick={() => setMethod("card")} title={t("form.card")} price={money(cardCents(base))} hint={t("form.cardHint")} />
          </div>
          {method === "card" && <div className="mt-5">{noTime ? <p className="text-ink-2">{t("form.noTimes", { email: view.contact })}</p> : <TimePicker times={times} value={time} onChange={setTime} />}</div>}
          {method === "bank" && <p className="mt-5 text-ink-2">{t("form.pickLater")}</p>}
        </Box>
        {method && !noTime && (
          <Box title={t("form.total")} right={<span className="ml-auto font-display text-lg font-semibold sm:text-xl" data-testid="session-total">{money(total)}</span>}>
            <label className="flex gap-3">
              <input type="checkbox" required checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 size-5 shrink-0 accent-blue" />
              <span>{SESSION_TERMS}</span>
            </label>
            <p className="mt-2 pl-8 text-sm"><Link href="/terms" target="_blank" className="text-blue hover:underline">{t("form.terms")}</Link></p>
            <div className="mt-5 flex flex-wrap items-center gap-4">
              <button type="submit" disabled={busy || leaving} className={primary}>{busy || leaving ? t("form.paying") : t("form.pay", { price: money(total) })}</button>
              <span className="text-sm text-ink-3">{t("form.secure")}</span>
            </div>
          </Box>
        )}
        {note && <p role="alert" className="text-red">{note}</p>}
      </form>
      <PrepDialog ref={dialog} code={code} place={place} minutes={view.minutes[place]} done={ready} onSaved={() => { setReady(true); setNote(null); }} />
    </>
  );
}
