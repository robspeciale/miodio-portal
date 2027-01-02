"use client";
// Picking a time: the list (grouped by day, in the visitor's own time zone),
// and the small form for who has already paid by bank.
import { useState, useSyncExternalStore, useTransition } from "react";
import { useTranslations } from "next-intl";
import { field, primary } from "@/components/orders/ui";
import { bookPaidSession } from "@/lib/session-orders/actions";

const never = () => () => {};
// Only the browser knows the visitor's time zone, so the list waits for it.
export const useZone = () => useSyncExternalStore(never, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => null);

export function TimePicker({ times, value, onChange }: { times: string[]; value: string; onChange: (v: string) => void }) {
  const t = useTranslations("session.form");
  const zone = useZone();
  const days = new Map<string, string[]>();
  if (zone) for (const s of times) {
    const day = new Date(s).toLocaleDateString("en-US", { timeZone: zone, weekday: "long", month: "long", day: "numeric" });
    days.set(day, [...(days.get(day) ?? []), s]);
  }
  return (
    <label className="flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t("when")}</span>
      <select required value={zone && times.includes(value) ? value : ""} onChange={(e) => onChange(e.target.value)} className={field} data-testid="session-time">
        <option value="" disabled>{t("pick")}</option>
        {[...days].map(([day, list]) => (
          <optgroup key={day} label={day}>
            {list.map((s) => <option key={s} value={s}>{day}, {new Date(s).toLocaleTimeString("en-US", { timeZone: zone!, hour: "numeric", minute: "2-digit", timeZoneName: "short" })}</option>)}
          </optgroup>
        ))}
      </select>
      <span className="text-ink-3">{t("yourZone")}</span>
    </label>
  );
}

export function PickPaidTime({ code, times }: { code: string; times: string[] }) {
  const t = useTranslations("session");
  const zone = useZone();
  const [time, setTime] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, run] = useTransition();
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => {
      e.preventDefault(); setNote(null);
      run(async () => {
        const r = await bookPaidSession(code, time, zone ?? "").catch(() => ({ status: "failed" as const }));
        if (r.status !== "booked") setNote(t(`errors.${r.status}`));
      });
    }}>
      <TimePicker times={times} value={time} onChange={setTime} />
      <div><button type="submit" disabled={busy} className={primary}>{busy ? t("paid.booking") : t("paid.book")}</button></div>
      {note && <p role="alert" className="text-sm text-red">{note}</p>}
    </form>
  );
}
