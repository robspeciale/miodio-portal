"use client";
// Team > Calendar: the week with every call and what else is in the
// connected Google Calendars. Two views on the same grid:
//   * Schedule: tap a call to see who it is; drag it to move it.
//   * Open hours: click or drag to paint when visitors may book. Saved as
//     you go; the hours repeat every week.
// All times are New York time, like the team's Google Calendar.
import { useMemo, useRef, useState, useSyncExternalStore, useTransition, type PointerEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { PortalInvite } from "@/components/team/portal-invite";
import { Toast } from "@/components/ui/toast";
import { cancelCall, moveCall, saveRules, setTakesCalls } from "@/lib/calendar/actions";
import { STEP, addDays, cellsOf, inTeamZone, isFree, isHoliday, momentOf, openSlots, spansOf, weekday, type CalendarRules } from "@/lib/calendar/rules";
import type { Week, WeekCall } from "@/lib/calendar/week";
import { sideBySide, type Block } from "./layout";
import "./calendar.css";

const never = () => () => {};
const DAY_START = 8, DAY_END = 20;   // the hours shown (more when a call falls outside)
const MOVE_STEP = 15;                // a dragged call snaps to quarter hours
const button = "inline-flex min-h-11 w-full items-center justify-center rounded-xl px-4 text-sm font-medium";
const quiet = `${button} border border-hair bg-surface-2 hover:border-ink-3`;
const round = "grid size-11 place-items-center rounded-full border border-hair text-xl leading-none text-ink-2 hover:border-ink-3 hover:text-ink";

// next: the one thing left to do before bookings can come in.
export type NextStep = "connect" | "nobody" | "hours" | null;

export function TeamCalendar({ week, next }: { week: Week; next: NextStep }) {
  const t = useTranslations("calendar");
  const locale = useLocale();
  const router = useRouter();
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  const [mode, setMode] = useState<"schedule" | "hours">("schedule");
  const [rules, setRules] = useState(week.rules);
  const [saved, setSaved] = useState<"saved" | "saving" | "failed" | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [asking, setAsking] = useState(false); // "Cancel this call?"
  const [message, setMessage] = useState<{ n: number; text: string; bad: boolean } | null>(null);
  // A call the person just dropped somewhere: shown there while it is saved.
  const [dropped, setDropped] = useState<{ id: string; starts: number } | null>(null);
  const [busy, start] = useTransition();
  const say = (text: string, bad = false) => setMessage((m) => ({ n: (m?.n ?? 0) + 1, text, bad }));

  // ---- the days and hours to draw ----
  const place = (ms: number) => inTeamZone(ms);
  const calls = week.calls.map((c) => {
    const from = dropped?.id === c.id ? dropped.starts : Date.parse(c.starts);
    const at = place(from);
    return { ...c, from, day: at.day, minute: at.minute, length: (Date.parse(c.ends) - Date.parse(c.starts)) / 60_000 };
  });
  const painting = mode === "hours";
  // The hint above the calendar stays while painting, with new words once it
  // is done: if it went away, the calendar would jump under the pointer.
  const [firstNext] = useState(next);
  const hint = next ?? (painting && firstNext === "hours" ? "ready" : null);
  // Monday to Friday, plus the weekend when a call is there.
  const weekend = !painting && calls.some((c) => weekday(c.day) > 5);
  const days = Array.from({ length: weekend ? 7 : 5 }, (_, i) => addDays(week.monday, i));
  const [phoneDay, setPhoneDay] = useState<string | null>(null);
  const onPhone = phoneDay && days.includes(phoneDay) ? phoneDay : days.includes(week.today) ? week.today : days[0];
  const fromHour = Math.min(DAY_START, ...calls.map((c) => Math.floor(c.minute / 60)));
  const toHour = Math.max(DAY_END, ...calls.map((c) => Math.ceil((c.minute + c.length) / 60)));
  const top = (minute: number) => `calc(var(--h) * ${(minute - fromHour * 60) / 60})`;
  const tall = (minutes: number) => `calc(var(--h) * ${minutes / 60} - 2px)`;

  // ---- words ----
  const dayWord = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { timeZone: "UTC", ...options });
  const clock = (minute: number) => new Date(Date.UTC(2027, 0, 1, 0, minute)).toLocaleTimeString(locale, { timeZone: "UTC", hour: "numeric", minute: "2-digit" });
  const when = (day: string, minute: number) => t("when", { day: dayWord(day, { weekday: "long", month: "long", day: "numeric" }), time: clock(minute) });

  // How many times visitors can book this week: the same sums as the booking page.
  const openCount = useMemo(() => {
    const from = momentOf(week.monday, 0), to = momentOf(addDays(week.monday, 7), 0);
    return new Set(week.hosts.flatMap((h) => openSlots(rules, h, week.now)).filter((s) => s >= from && s < to)).size;
  }, [rules, week]);

  // ---- open hours: every change is saved at once ----
  function save(next: CalendarRules) {
    setRules(next);
    setSaved("saving");
    start(async () => {
      const ok = await saveRules(next);
      setSaved(ok ? "saved" : "failed");
      if (ok) router.refresh();
    });
  }
  const paint = useRef<{ on: boolean; rules: CalendarRules; day: string; minute: number } | null>(null);
  function setCell(day: string, minute: number, on: boolean, from: CalendarRules): CalendarRules {
    const key = String(weekday(day));
    const cells = cellsOf(from.hours[key]);
    if (on) cells.add(minute); else cells.delete(minute);
    return { ...from, hours: { ...from.hours, [key]: spansOf(cells) } };
  }
  const cellUnder = (e: PointerEvent) => document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-cell]")?.dataset.cell?.split("|");

  // ---- dragging a call ----
  const drag = useRef<{ call: WeekCall; x: number; y: number; grab: number; moved: boolean; to: number | null } | null>(null);
  const [dragging, setDragging] = useState<{ id: string; day: string; minute: number } | null>(null);
  const justDragged = useRef(false);

  function pointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const cell = painting && (e.target as HTMLElement).closest<HTMLElement>("[data-cell]")?.dataset.cell?.split("|");
    if (cell) {
      e.preventDefault();
      const on = !cellsOf(rules.hours[String(weekday(cell[0]))]).has(Number(cell[1]));
      paint.current = { on, rules: setCell(cell[0], Number(cell[1]), on, rules), day: cell[0], minute: Number(cell[1]) };
      setRules(paint.current.rules);
      return;
    }
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-call]");
    const call = el && week.calls.find((c) => c.id === el.dataset.call);
    justDragged.current = false;
    if (!painting && call?.movable && !busy) {
      drag.current = { call, x: e.clientX, y: e.clientY, grab: e.clientY - el!.getBoundingClientRect().top, moved: false, to: null };
    }
  }
  function pointerMove(e: PointerEvent<HTMLDivElement>) {
    if (paint.current) {
      const cell = cellUnder(e);
      if (!cell) return;
      const p = paint.current, minute = Number(cell[1]);
      // A quick drag skips cells: fill in the ones between the last and this.
      const last = p.day === cell[0] ? p.minute : minute;
      for (let m = Math.min(last, minute); m <= Math.max(last, minute); m += STEP) p.rules = setCell(cell[0], m, p.on, p.rules);
      p.day = cell[0];
      p.minute = minute;
      setRules(p.rules);
      return;
    }
    const d = drag.current;
    if (!d || (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6)) return;
    if (!d.moved) {
      d.moved = true;
      // Keep following the pointer outside the grid. Only now: captured from
      // the start, a plain tap would never reach the call's button.
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const column = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-day]")].find((c) => {
      const r = c.getBoundingClientRect();
      return r.width > 0 && e.clientX >= r.left && e.clientX < r.right;
    });
    if (!column) return;
    const r = column.getBoundingClientRect();
    const raw = fromHour * 60 + ((e.clientY - d.grab - r.top) / r.height) * (toHour - fromHour) * 60;
    const length = (Date.parse(d.call.ends) - Date.parse(d.call.starts)) / 60_000;
    const minute = Math.max(fromHour * 60, Math.min(toHour * 60 - length, Math.round(raw / MOVE_STEP) * MOVE_STEP));
    const day = column.dataset.day!;
    d.to = momentOf(day, minute);
    setDragging({ id: d.call.id, day, minute });
  }
  function pointerUp() {
    if (paint.current) {
      const next = paint.current.rules;
      paint.current = null;
      return save(next);
    }
    const d = drag.current;
    drag.current = null;
    setDragging(null);
    if (!d?.moved) return;
    justDragged.current = true; // the click that follows is not a tap
    setSelected(d.call.id);
    if (d.to && d.to !== Date.parse(d.call.starts)) move(d.call, d.to);
  }
  function pointerCancel() {
    if (paint.current) { paint.current = null; setRules(week.rules); }
    drag.current = null;
    setDragging(null);
  }

  // ---- changing a call ----
  function move(call: WeekCall, to: number) {
    setDropped({ id: call.id, starts: to });
    start(async () => {
      const result = await moveCall(call.id, call.starts, new Date(to).toISOString());
      const at = inTeamZone(to);
      if (result === "moved") say(t("moved", { when: when(at.day, at.minute), name: call.name }));
      else say(t(`moveProblem.${result}`), true);
      router.refresh();
      start(() => setDropped(null)); // from here on, what is really saved
    });
  }
  function cancel(call: WeekCall) {
    start(async () => {
      const ok = await cancelCall(call.id, call.starts);
      if (ok) say(t("cancelled", { name: call.name }));
      else say(t("moveProblem.failed"), true);
      setAsking(false);
      router.refresh();
    });
  }

  const picked = calls.find((c) => c.id === selected) ?? null;
  const go = (monday: string) => { setSelected(null); setPhoneDay(null); router.push(`/team/calendar?week=${monday}`); };
  const seg = (value: typeof mode, label: string) => (
    <button type="button" aria-pressed={mode === value} onClick={() => setMode(value)}
      className={`min-h-10 flex-1 whitespace-nowrap rounded-lg px-4 text-sm ${mode === value ? "bg-blue text-white" : "text-ink-2 hover:text-ink"}`}>{label}</button>
  );

  return (
    <div>
      {message && (message.bad
        ? <p key={message.n} role="alert" className="mb-4 rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{message.text}</p>
        : <Toast key={message.n}>{message.text}</Toast>)}

      {hint && <p className="mb-5 rounded-xl border border-ice/30 bg-ice/10 px-4 py-3 text-sm text-ink">{t(`next.${hint}`)}</p>}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {week.canManage ? (
          <div role="group" aria-label={t("show")} className="flex w-full rounded-xl border border-hair bg-surface p-1 sm:w-auto">
            {seg("schedule", t("schedule"))}{seg("hours", t("openHours"))}
          </div>
        ) : <span />}
        <div className="flex w-full items-center justify-between gap-2 sm:w-auto">
          <button type="button" className={round} aria-label={t("earlier")} onClick={() => go(addDays(week.monday, -7))}>‹</button>
          <strong className="min-w-40 text-center font-medium">
            {t("week", { from: dayWord(days[0], { month: "short", day: "numeric" }), to: dayWord(days[days.length - 1], { month: "short", day: "numeric" }) })}
          </strong>
          <button type="button" className={round} aria-label={t("later")} onClick={() => go(addDays(week.monday, 7))}>›</button>
          {!days.includes(week.today) && (
            <button type="button" className="min-h-11 rounded-xl border border-hair px-3 text-sm text-ink-2 hover:text-ink" onClick={() => go(week.today)}>{t("today")}</button>
          )}
        </div>
      </div>

      {inBrowser && (
        <>
          <div className="cal-days" style={{ "--cols": days.length } as React.CSSProperties}>
            {days.map((day) => (
              <button key={day} type="button" aria-pressed={day === onPhone} onClick={() => setPhoneDay(day)}
                className={`min-h-14 rounded-xl text-xs leading-tight ${day === onPhone ? "bg-blue text-white" : "bg-surface text-ink-2"}`}>
                {dayWord(day, { weekday: "short" })}<b className="block text-lg font-semibold">{Number(day.slice(8))}</b>
              </button>
            ))}
          </div>

          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
            <div className={`cal-grid${painting ? " painting" : ""} select-none`} style={{ "--cols": days.length, "--rows": toHour - fromHour } as React.CSSProperties}
              onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerCancel}>
              <div className="hd" />
              {days.map((day) => <div key={day} className={`hd${day === week.today ? " today" : ""}`}>{dayWord(day, { weekday: "short" })}<b>{Number(day.slice(8))}</b></div>)}
              <div className="hours">
                {Array.from({ length: toHour - fromHour }, (_, i) => fromHour + i).map((h) => (
                  <span key={h} style={{ top: top(h * 60) }}>{new Date(Date.UTC(2027, 0, 1, h)).toLocaleTimeString(locale, { timeZone: "UTC", hour: "numeric" })}</span>
                ))}
              </div>
              {days.map((day) => {
                // What is on this day, cut to the hours shown.
                const start0 = momentOf(day, 0), end0 = momentOf(addDays(day, 1), 0);
                const minuteOf = (ms: number) => (ms <= start0 ? 0 : ms >= end0 ? 1440 : place(ms).minute);
                const events = week.events.filter((e) => e.span[0] < end0 && e.span[1] > start0)
                  .map((e) => ({ ...e, from: Math.max(fromHour * 60, minuteOf(e.span[0])), to: Math.min(toHour * 60, minuteOf(e.span[1])) }))
                  .filter((e) => e.to > e.from);
                const here = calls.filter((c) => (dragging?.id === c.id ? dragging.day : c.day) === day)
                  .map((c) => ({ ...c, minute: dragging?.id === c.id ? dragging.minute : c.minute }));
                const lanes = sideBySide([
                  ...events.map((e): Block => ({ id: e.id, from: e.from, to: e.to })),
                  ...here.filter((c) => c.id !== dragging?.id).map((c): Block => ({ id: c.id, from: c.minute, to: c.minute + c.length })),
                ]);
                const box = (id: string, from: number, minutes: number) => {
                  const { lane, lanes: n } = lanes.get(id) ?? { lane: 0, lanes: 1 };
                  return { top: top(from), height: tall(minutes), left: `calc(${(lane / n) * 100}% + 4px)`, width: `calc(${100 / n}% - 8px)` };
                };
                const cells = cellsOf(rules.hours[String(weekday(day))]);
                const now = place(week.now);
                return (
                  <div key={day} data-day={day} className={`c${day === onPhone ? " on" : ""}`}>
                    {isHoliday(day) ? <div className="ev g" style={{ inset: 4 }}>{t("holiday")}</div>
                      : !painting && spansOf(cells).map(([a, b]) => <div key={a} className="open" style={{ top: top(a), height: tall(b - a) }} />)}
                    {events.map((e) => <div key={e.id} className="ev g" title={e.title ?? undefined} style={box(e.id, e.from, e.to - e.from)}>{e.title || (e.title === null ? t("busyOther", { name: e.host.split(" ")[0] }) : t("busy"))}</div>)}
                    {here.map((c) => (
                      <button key={c.id} type="button" data-call={c.id} aria-pressed={c.id === selected} disabled={painting}
                        aria-label={`${c.name}, ${when(day, c.minute)}`}
                        className={`ev b ${c.movable ? "can" : "fixed"}${dragging?.id === c.id ? " drag" : ""}`} style={box(c.id, c.minute, c.length)}
                        // detail 0 = pressed with the keyboard, never the end of a drag.
                        onClick={(e) => { if (e.detail === 0 || !justDragged.current) { setSelected(c.id); setAsking(false); } }}>
                        <b>{c.name}</b>{clock(c.minute)}
                      </button>
                    ))}
                    {day === week.today && now.minute >= fromHour * 60 && now.minute < toHour * 60 && <div className="now" style={{ top: top(now.minute) }} />}
                    {painting && !isHoliday(day) && Array.from({ length: ((DAY_END - DAY_START) * 60) / STEP }, (_, i) => DAY_START * 60 + i * STEP).map((m) => (
                      <button key={m} type="button" className="cell" data-cell={`${day}|${m}`} style={{ top: top(m) }} aria-pressed={cells.has(m)}
                        aria-label={`${dayWord(day, { weekday: "long" })} ${clock(m)}`}
                        // detail 0 = pressed with the keyboard; the mouse paints (above).
                        onClick={(e) => { if (e.detail === 0) save(setCell(day, m, !cells.has(m), rules)); }} />
                    ))}
                  </div>
                );
              })}
            </div>

            <aside aria-live="polite" className="rounded-2xl border border-hair bg-surface p-5 xl:sticky xl:top-6">
              {painting ? (
                <HoursPanel week={week} rules={rules} count={openCount} saved={saved} onSave={save}
                  onTakes={(id, on) => start(async () => { if (!(await setTakesCalls(id, on))) say(t("saveFailed"), true); router.refresh(); })} />
              ) : picked ? (
                <CallPanel key={picked.id} call={picked} when={when(picked.day, picked.minute)} busy={busy} asking={asking} setAsking={setAsking}
                  onCancel={() => cancel(picked)} onMove={(day, minute) => {
                    const to = momentOf(day, minute);
                    // A quick check here saves a trip; the server checks again.
                    const host = week.hosts.length === 1 ? week.hosts[0] : null;
                    const own: [number, number] = [Date.parse(picked.starts), Date.parse(picked.ends)];
                    const others = host && { events: host.events, calls: host.calls.filter(([a]) => a !== own[0]) };
                    if (to <= week.now || (others && !isFree(to, { ...rules, minutes: picked.length }, others))) return say(t("moveProblem.taken"), true);
                    move(picked, to);
                  }} />
              ) : (
                <>
                  <h2 className="font-display text-xl font-semibold tracking-tight">{calls.length ? t("pickCall") : t("noCalls")}</h2>
                  <p className="mt-2 text-sm text-ink-2">{t("openThisWeek", { count: openCount })}</p>
                </>
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
}

const Small = ({ title, children }: { title: string; children: ReactNode }) => (
  <><h3 className="mb-1.5 mt-5 text-sm text-ink-3">{title}</h3>{children}</>
);

// Who the call is with, and what can be done with it.
function CallPanel({ call, when, busy, asking, setAsking, onCancel, onMove }: {
  call: WeekCall & { day: string; minute: number }; when: string; busy: boolean; asking: boolean;
  setAsking: (on: boolean) => void; onCancel: () => void; onMove: (day: string, minute: number) => void;
}) {
  const t = useTranslations("calendar");
  const [day, setDay] = useState(call.day);
  const [time, setTime] = useState(`${String(Math.floor(call.minute / 60)).padStart(2, "0")}:${String(call.minute % 60).padStart(2, "0")}`);
  const field = "min-h-11 w-full min-w-0 rounded-lg border border-hair bg-surface-2 px-3 text-base sm:text-sm";
  const list = (items: string[]) => <ul className="grid gap-1.5 text-sm">{items.map((x) => <li key={x}>{x}</li>)}</ul>;
  return (
    <>
      <h2 className="font-display text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{call.name}</h2>
      <p className="mt-2 text-sm text-ink-2 [overflow-wrap:anywhere]">
        {call.company && call.company !== call.name && <>{call.company}<br /></>}{when}<br />{t(`kind.${call.kind}`)}
        {call.hostName && <> · {t("with", { name: call.hostName })}</>}<br />{call.email}
      </p>
      {call.declined && <p className="mt-3 rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-sm text-amber">{t("declined")}</p>}
      {call.waiting && <p className="mt-3 rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-sm text-amber">{t("waiting")}</p>}
      {call.pains.length > 0 && <Small title={t("pains")}>{list(call.pains)}</Small>}
      {call.offers.length > 0 && <Small title={t("offers")}>{list(call.offers)}</Small>}
      <div className="mt-5 grid gap-2.5">
        {call.meetUrl && <a className={`${button} bg-blue text-white hover:opacity-90`} href={call.meetUrl} target="_blank" rel="noreferrer">{t("join")}</a>}
        {call.leadId && <a className={quiet} href={`/team/leads/${call.leadId}`}>{t("openLead")}</a>}
        {call.portal && <PortalInvite key={call.id} bookingId={call.id} access={call.portal} className={quiet} />}
        {call.movable && (asking ? (
          <>
            <button type="button" className={`${button} border border-red/40 text-red hover:bg-red/10`} disabled={busy} onClick={onCancel}>{busy ? t("working") : t("cancelYes")}</button>
            <button type="button" className={quiet} disabled={busy} onClick={() => setAsking(false)}>{t("cancelNo")}</button>
          </>
        ) : <button type="button" className={quiet} onClick={() => setAsking(true)}>{t("cancel")}</button>)}
      </div>
      {call.movable && (
        // The same as dragging, for keyboards and phones.
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-blue">{t("moveTo")}</summary>
          <form className="mt-3 grid gap-2.5" onSubmit={(e) => {
            e.preventDefault();
            const [h, m] = time.split(":").map(Number);
            if (/^\d{4}-\d\d-\d\d$/.test(day) && Number.isInteger(h) && Number.isInteger(m)) onMove(day, h * 60 + m);
          }}>
            <input type="date" required aria-label={t("date")} className={field} value={day} onChange={(e) => setDay(e.target.value)} />
            <input type="time" required step={MOVE_STEP * 60} aria-label={t("time")} className={field} value={time} onChange={(e) => setTime(e.target.value)} />
            <button className={quiet} disabled={busy}>{busy ? t("working") : t("move")}</button>
          </form>
        </details>
      )}
      <p className="mt-4 text-sm text-ink-3">{call.movable ? t("dragHint", { name: call.name.split(" ")[0] }) : t("fixedHint")}</p>
    </>
  );
}

// The rules beside the painted hours.
function HoursPanel({ week, rules, count, saved, onSave, onTakes }: {
  week: Week; rules: CalendarRules; count: number; saved: "saved" | "saving" | "failed" | null;
  onSave: (rules: CalendarRules) => void; onTakes: (id: string, on: boolean) => void;
}) {
  const t = useTranslations("calendar");
  const choose = (key: Exclude<keyof CalendarRules, "hours">, options: [number, string][]) => (
    <label className="flex items-center justify-between gap-3 border-b border-hair py-2.5 text-sm">
      {t(`rules.${key}`)}
      <select className="min-h-11 rounded-lg border border-hair bg-surface-2 px-2.5 text-base sm:text-sm" value={rules[key]} onChange={(e) => onSave({ ...rules, [key]: Number(e.target.value) })}>
        {/* A value set elsewhere stays in the list, so the box never lies. */}
        {!options.some(([v]) => v === rules[key]) && <option value={rules[key]}>{rules[key]}</option>}
        {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select>
    </label>
  );
  const minutes = (n: number): [number, string] => [n, t("minutes", { count: n })];
  return (
    <>
      <p className="font-display text-6xl font-semibold tracking-tighter">{count}</p>
      <p className="mt-2 text-sm text-ink-2">{t("paintHint", { count })}</p>
      <p role="status" className={`mt-2 min-h-5 text-sm ${saved === "failed" ? "text-red" : "text-ink-3"}`}>
        {saved === "saving" ? t("saving") : saved === "saved" ? t("saved") : saved === "failed" ? t("saveFailed") : ""}
      </p>
      <div className="mt-2">
        {choose("minutes", [15, 20, 30, 45, 60].map(minutes))}
        {choose("gap", [[0, t("none")], ...[5, 10, 15, 30].map(minutes)])}
        {choose("noticeHours", [[4, t("hours", { count: 4 })], ...[1, 2, 3, 7].map((d): [number, string] => [d * 24, t("days", { count: d })])])}
        {choose("daysAhead", [7, 14, 21, 28, 42].map((d): [number, string] => [d, t("weeks", { count: d / 7 })]))}
        {choose("remoteMinutes", [60, 90, 120, 150, 180].map(minutes))}
        {choose("onsiteMinutes", [90, 120, 180, 240, 300].map(minutes))}
        {choose("onsiteNoticeHours", [2, 3, 5, 7, 10].map((d): [number, string] => [d * 24, t("days", { count: d })]))}
      </div>
      {week.people.length > 0 && (
        <fieldset className="mt-5">
          <legend className="mb-1.5 text-sm text-ink-3">{t("whoTakes")}</legend>
          {week.people.map((p) => (
            <label key={p.id} className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" className="size-4 accent-(--blue)" checked={p.takesCalls} onChange={(e) => onTakes(p.id, e.target.checked)} />
              <span>{p.name}{!p.working && <span className="block text-xs text-amber">{t("notWorking")}</span>}</span>
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}
