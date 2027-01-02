"use client";
// The purchase itself: where, who, bank or card, the preparation pop-up, the
// time (by card), the documents, the boxes and the signature. Then Stripe's page.
import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Box, field, outline, primary, useMoney } from "@/components/orders/ui";
import { BANK_NOTICE, SESSION_PRICE_WORDS, SESSION_REFUND_SUMMARY, SIGNING_NOTICE, SPANISH_NOTICE } from "@/lib/legal/words";
import { paySession } from "@/lib/session-orders/actions";
import type { Method } from "@/lib/session-orders/order";
import { lengthWords } from "@/lib/session-orders/prep";
import type { OpenView } from "@/lib/session-orders/view";
import { TimePicker, useZone } from "./pick-time";
import { PrepDialog } from "./prep-dialog";

// One choice of two: a box with a round mark, its price and a line below.
function Choice({ name, value, checked, onPick, title, price, hint }: { name: string; value: string; checked: boolean; onPick: () => void; title: string; price: string; hint: string }) {
  return (
    <label className={`flex cursor-pointer gap-3 rounded-2xl border p-4 ${checked ? "border-blue" : "border-hair hover:border-ink-3"}`}>
      <input type="radio" name={name} value={value} checked={checked} onChange={onPick} className="mt-1 size-4 shrink-0 accent-blue" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap justify-between gap-x-4 font-medium"><span>{title}</span><span>{price}</span></span>
        <span className="mt-1 block text-sm text-ink-2">{hint}</span>
      </span>
    </label>
  );
}

// What the documents are filled in with.
const documentFields = ["address", "name", "email", "company", "entity", "businessAddress", "title"];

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
  const [business, setBusiness] = useState(view.start.business);
  // When each box was ticked, by its words: other words are another box, so a
  // change of place or payment asks again.
  const [ticked, setTicked] = useState<Record<string, string>>({});
  const [signature, setSignature] = useState("");
  const [ready, setReady] = useState(view.prepDone);
  const [note, setNote] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [busy, run] = useTransition();

  const times = view.times[place];
  const total = view.prices[place]; // the same for every way to pay
  const boxes = method ? view.boxes[place][method] : [];
  const noTime = method === "card" && times.length === 0;
  const readFirst = () => dialog.current?.showModal();

  const pay = () => run(async () => {
    const r = await paySession(code, {
      place, address, name, email, method: method ?? "", title: business.title, company: business.company, entity: business.entity, businessAddress: business.address,
      timeZone: zone ?? "", start: method === "card" ? time : null, totalCents: total, boxes: boxes.map((text) => ({ text, at: ticked[text] ?? "" })), signature,
    }).catch(() => ({ status: "failed" as const }));
    if (r.status === "pay") { setLeaving(true); window.location.assign(r.url); return; }
    if (r.status === "taken") setTime("");
    if (r.status === "prep") readFirst();
    setNote(t(`errors.${r.status}`));
  });

  // One line about the business they sign for.
  const fieldName = { company: "company", entity: "entity", address: "businessAddress", title: "title" } as const;
  const detail = (key: keyof typeof business, label: "company" | "entity" | "businessAddress" | "jobTitle", fill: string, max: number, min = 1, placeholder?: string) => (
    <label className="flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t(`form.${label}`)}</span>
      <input name={fieldName[key]} required minLength={min} maxLength={max} autoComplete={fill} placeholder={placeholder}
        value={business[key]} onChange={(e) => setBusiness({ ...business, [key]: e.target.value })} className={field} /></label>
  );

  return (
    <>
      <form method="post" action={`/strategy-session/${code}/documents`} target="_blank" className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); setNote(null); if (ready) pay(); else readFirst(); }}>
        <Box title={t("form.where")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Choice name="place" value="remote" checked={place === "remote"} onPick={() => setPlace("remote")} title={t("form.remote")} price={money(view.prices.remote)}
              hint={t("form.remoteHint", { length: lengthWords(view.minutes.remote) })} />
            <Choice name="place" value="onsite" checked={place === "onsite"} onPick={() => setPlace("onsite")} title={t("form.onsite")} price={money(view.prices.onsite)}
              hint={t("form.onsiteHint", { length: lengthWords(view.minutes.onsite), travel: money(view.travelCents) })} />
          </div>
          {place === "onsite" && (
            <label className="mt-4 flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t("form.address")}</span>
              <input name="address" required minLength={5} maxLength={300} autoComplete="street-address" value={address} onChange={(e) => setAddress(e.target.value)} className={field} /></label>
          )}
        </Box>
        <Box title={t("form.who")}>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t("form.name")}</span>
              <input name="name" required maxLength={100} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={field} /></label>
            <label className="flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t("form.email")}</span>
              <input name="email" required type="email" maxLength={320} autoComplete="email" readOnly={view.emailLocked} value={email} onChange={(e) => setEmail(e.target.value)} className={`${field} read-only:text-ink-3`} />
              {view.emailLocked && <span className="text-ink-3">{t("form.emailLocked")}</span>}</label>
          </div>
        </Box>
        <Box title={t("form.business")}>
          <p className="mb-4 text-sm text-ink-2">{t("form.businessHint")}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {detail("company", "company", "organization", 200)}
            {detail("entity", "entity", "off", 100, 2, t("form.entityPlaceholder"))}
            {detail("address", "businessAddress", "street-address", 300, 5)}
            {detail("title", "jobTitle", "organization-title", 100)}
          </div>
        </Box>
        <Box title={t("form.prep")}>
          <p role="status" className={ready ? "text-ink" : "text-ink-2"}>{t(ready ? "form.prepDone" : "form.prepNeeded")}</p>
          <p className="mt-4"><button type="button" onClick={readFirst} className={outline}>{t(ready ? "form.prepAgain" : "form.prepOpen")}</button></p>
        </Box>
        <Box title={t("form.how")}>
          <div className="grid gap-3">
            <Choice name="method" value="bank" checked={method === "bank"} onPick={() => setMethod("bank")} title={t("form.bank")} price={money(total)} hint={BANK_NOTICE} />
            <Choice name="method" value="card" checked={method === "card"} onPick={() => setMethod("card")} title={t("form.card")} price={money(total)} hint={t("form.cardHint")} />
          </div>
          {method === "card" && <div className="mt-5">{noTime ? <p className="text-ink-2">{t("form.noTimes", { email: view.contact })}</p> : <TimePicker times={times} value={time} onChange={setTime} />}</div>}
          {method === "bank" && <p className="mt-5 text-ink-2">{t("form.pickLater")}</p>}
        </Box>
        {method && !noTime && (
          <Box title={t("form.total")} right={<span className="ml-auto font-display text-lg font-semibold sm:text-xl" data-testid="session-total">{money(total)}</span>}>
            <p className="text-sm text-ink-2">{SESSION_PRICE_WORDS}</p>
            {view.spanish && <p lang="es" className="mt-5 rounded-2xl border border-amber/30 bg-amber/10 p-4">{SPANISH_NOTICE}</p>}
            <h3 className="mt-6 font-medium">{t("form.documents")}</h3>
            <p className="mt-1 text-sm text-ink-2">{t("form.documentsHint")}</p>
            <p className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3">
              {/* Posts what is filled in to the documents page, in a new tab. It doesn't pay. */}
              <button type="button" className={outline} onClick={(e) => {
                const form = e.currentTarget.form!;
                if (documentFields.every((n) => { const f = form.elements.namedItem(n); return !(f instanceof HTMLInputElement) || f.reportValidity(); })) form.submit();
              }}>{t("form.openDocuments")}</button>
              <Link href="/terms" target="_blank" className="text-sm text-blue hover:underline">{t("form.terms")}</Link>
              <a href="/terms/pdf" target="_blank" className="text-sm text-blue hover:underline">{t("form.termsPdf")}</a>
            </p>
            <h3 className="mt-7 font-medium">{t("form.agree")}</h3>
            <p className="mt-3 font-bold">{SESSION_REFUND_SUMMARY}</p>
            <p className="mt-3 font-bold">{SIGNING_NOTICE}</p>
            <div className="mt-4 flex flex-col gap-4" data-testid="session-boxes">
              {boxes.map((text) => (
                <label key={text} className="flex gap-3">
                  <input type="checkbox" required checked={Boolean(ticked[text])} className="mt-1 size-5 shrink-0 accent-blue"
                    onChange={(e) => setTicked({ ...ticked, [text]: e.target.checked ? new Date().toISOString() : "" })} />
                  <span>{text}</span>
                </label>
              ))}
            </div>
            <label className="mt-6 flex flex-col gap-1.5 text-sm sm:max-w-sm"><span className="text-ink-2">{t("form.signature")}</span>
              <input required maxLength={100} autoComplete="off" value={signature} onChange={(e) => setSignature(e.target.value)} className={field} /></label>
            <div className="mt-5 flex flex-wrap items-center gap-4">
              <button type="submit" disabled={busy || leaving} className={primary}>{busy || leaving ? t("form.paying") : t("form.sign", { price: money(total) })}</button>
              <span className="text-sm text-ink-3">{t("form.secure")}</span>
            </div>
          </Box>
        )}
        {note && <p role="alert" className="text-red">{note}</p>}
      </form>
      <PrepDialog ref={dialog} code={code} done={ready} onSaved={() => { setReady(true); setNote(null); }} />
    </>
  );
}
