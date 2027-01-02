"use client";
// "Talk to a person", beside the order chat: a free call at an open time, or a
// message to the team. Either way the team gets what was said in the chat.
import Link from "next/link";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { bookPerson, messagePerson, personTimes } from "@/lib/orders/portal-actions";
import { timeWords } from "@/lib/calendar/words";
import { Box, field, outline, primary } from "./ui";

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function TalkToPerson({ chatId, hasChat }: { chatId: string | null; hasChat: boolean }) {
  const t = useTranslations("orderNew");
  const [way, setWay] = useState<"call" | "message" | null>(null);
  const [times, setTimes] = useState<string[] | null>(null); // null: still looking
  const [pick, setPick] = useState("");
  const [done, setDone] = useState<{ text: string; threadId?: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, run] = useTransition();
  const problem = (status: string) => setNote(t(`errors.${status}` as "errors.failed"));

  const open = (next: "call" | "message") => {
    setWay(next); setNote(null);
    if (next === "call") { setTimes(null); run(async () => setTimes((await personTimes().catch(() => null)) ?? [])); }
  };
  const book = () => run(async () => {
    const r = await bookPerson(chatId, pick, zone()).catch(() => ({ status: "failed" as const }));
    if (!("reply" in r)) return problem(r.status);
    if (r.status === "booked") return setDone({ text: r.reply });
    setNote(r.reply); setTimes(r.times); setPick("");
  });
  const send = () => run(async () => {
    const r = await messagePerson(chatId, t("person.subject"), text).catch(() => ({ status: "failed" as const }));
    if (r.status === "sent") setDone({ text: t("person.sent"), threadId: r.threadId }); else problem(r.status);
  });

  return (
    <Box title={t("person.title")}>
      {done ? (
        <div role="status"><p>{done.text}</p>
          {done.threadId && <Link href={`/messages/${done.threadId}`} className="mt-2 inline-block font-medium text-blue hover:underline">{t("person.open")}</Link>}</div>
      ) : (
        <>
          <p className="text-ink-2">{t("person.intro")}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {(["call", "message"] as const).map((w) => (
              <button key={w} type="button" aria-expanded={way === w} onClick={() => open(w)} disabled={busy} className={`${outline} ${way === w ? "border-blue text-blue" : ""}`}>{t(`person.${w}`)}</button>
            ))}
          </div>
          {way === "call" && (times === null ? <p role="status" className="mt-4 text-ink-3">{t("person.loading")}</p>
            : times.length === 0 ? <p className="mt-4 text-ink-2">{t("person.noTimes")}</p> : (
              <form className="mt-4 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); setNote(null); book(); }}>
                <label className="flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t("person.pick")}</span>
                  <select required value={pick} onChange={(e) => setPick(e.target.value)} className={field}>
                    <option value="" disabled>{t("person.pick")}</option>
                    {times.map((s) => <option key={s} value={s}>{timeWords(s, zone())}</option>)}
                  </select></label>
                <div><button type="submit" disabled={busy} className={primary}>{busy ? t("person.booking") : t("person.book")}</button></div>
              </form>
            ))}
          {way === "message" && (
            <form className="mt-4 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); setNote(null); send(); }}>
              <label className="flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t("person.label")}</span>
                <textarea required rows={4} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} className={field} /></label>
              {hasChat && <p className="text-sm text-ink-3">{t("person.summaryNote")}</p>}
              <div><button type="submit" disabled={busy} className={primary}>{busy ? t("order.sending") : t("person.send")}</button></div>
            </form>
          )}
          {note && <p role="alert" className="mt-3 text-sm text-red">{note}</p>}
        </>
      )}
    </Box>
  );
}
