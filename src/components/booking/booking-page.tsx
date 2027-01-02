"use client";
// The visitor's booking page: pick a time on the light fibers, say who you
// are, and see "You're all set". The same page shows an existing call
// (/book/<uid>), where the time can be changed or the call cancelled.
//
// Times are shown in the visitor's own time zone. Only their browser knows
// it, so the times are drawn once the page runs in the browser.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { LegalLinks } from "@/components/legal/legal-links";
import { Logo } from "@/components/logo";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { googleLink } from "@/lib/calendar/add-links";
import type { MyCall } from "@/lib/calendar/my-call";
import { bookCall, cancelMyCall, moveMyCall, timesToMove, type BookAnswer } from "@/lib/calendar/public-actions";
import { isHoliday } from "@/lib/calendar/rules";
import { startFibers, type Fibers } from "./fibers";
import { weeksOf } from "./weeks";
import "./booking.css";

type Props = {
  times: string[];       // open times (ISO), soonest first
  minutes: number;       // how long a call is
  call?: MyCall | null;  // the visitor's own call, on /book/<uid>
  gone?: boolean;        // that call is over, cancelled or unknown
};

const EMAIL = "sales@miodiollc.com";
const never = () => () => {};
// The browser's time zone; null while the page is still being drawn on the server.
const useZone = () => useSyncExternalStore(never, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => null);

const ICONS = {
  clock: <><circle cx="10" cy="10" r="7.5" /><path d="M10 5.8V10l2.8 1.8" /></>,
  camera: <><rect x="2.5" y="5.5" width="10" height="9" rx="2" /><path d="m12.5 9 5-2.6v7.2l-5-2.6" /></>,
  globe: <><circle cx="10" cy="10" r="7.5" /><path d="M2.5 10h15M10 2.5c2.4 2.2 3.4 4.7 3.4 7.5s-1 5.3-3.4 7.5c-2.4-2.2-3.4-4.7-3.4-7.5s1-5.3 3.4-7.5" /></>,
};
const Fact = ({ icon, children }: { icon: keyof typeof ICONS; children: string }) => (
  <li><svg viewBox="0 0 20 20" aria-hidden="true">{ICONS[icon]}</svg>{children}</li>
);

export function BookingPage({ times: firstTimes, minutes, call: firstCall = null, gone = false }: Props) {
  const t = useTranslations("book");
  const locale = useLocale();
  const zone = useZone();
  const [times, setTimes] = useState(firstTimes);
  const [call, setCall] = useState(firstCall);
  const [moving, setMoving] = useState(false);           // choosing a new time for `call`
  const [pick, setPick] = useState<string | null>(null); // the time they tapped
  const [week, setWeek] = useState(0);
  const [who, setWho] = useState({ name: "", email: "" });
  const [error, setError] = useState<{ field?: "name" | "email"; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null); // "Your call is cancelled..."
  const [asking, setAsking] = useState(false);           // "Cancel this call?"
  const [answer, setAnswer] = useState<BookAnswer | null>(null); // the last try, so the bot check starts over
  const [checked, setChecked] = useState(false);         // Cloudflare says: a person
  const [blocked, setBlocked] = useState(false);         // Cloudflare's check can't load
  const [busy, start] = useTransition();
  const done = call !== null && !moving;

  const weeks = useMemo(() => (zone ? weeksOf(times, zone) : null), [times, zone]);
  const shown = weeks?.list[Math.min(week, weeks.list.length - 1)];

  // Words for days and times, in the visitor's language and time zone.
  const word = (iso: string, options: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString(locale, { timeZone: zone ?? "UTC", ...options });
  const time = (iso: string) => word(iso, { hour: "numeric", minute: "2-digit" });
  const when = (iso: string) => t("when", { day: word(iso, { weekday: "long", month: "long", day: "numeric" }), time: time(iso) });
  // The columns are calendar days ("2027-01-05"), so they are read as UTC.
  const dayWord = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { timeZone: "UTC", ...options });

  // ---- the fibers ----
  const columns = shown?.days.length ?? 5;
  const page = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const strands = useRef<HTMLDivElement>(null);
  const fibers = useRef<Fibers | null>(null);
  // Tells the fibers where the columns and the open times are on the screen.
  const measure = useCallback(() => {
    const box = canvas.current?.getBoundingClientRect();
    const days = [...(strands.current?.querySelectorAll<HTMLElement>(".day") ?? [])];
    if (!box?.width || !days.length) return;
    fibers.current?.days(days.map((d) => {
      const r = d.getBoundingClientRect();
      return {
        x: r.left + r.width / 2 - box.left,
        open: [...d.querySelectorAll<HTMLElement>(".bead")].map((b) => b.parentElement!.getBoundingClientRect().top + b.offsetTop - box.top),
      };
    }), 29, days[0].querySelector(".track")!.getBoundingClientRect().top - box.top, days[0].getBoundingClientRect().bottom - box.top);
  }, []);
  useEffect(() => {
    if (gone || !canvas.current || !page.current) return;
    const fx = (fibers.current = startFibers(canvas.current, columns));
    const watch = new ResizeObserver(measure);
    watch.observe(page.current);
    return () => { watch.disconnect(); fx.stop(); };
  }, [gone, columns, measure]);
  const pickedDay = pick && shown ? shown.days.findIndex((d) => d.slots.some((s) => s.start === pick)) : -1;
  useLayoutEffect(measure); // after every change on the page
  useEffect(() => { fibers.current?.beam(done); }, [done, columns]);
  useEffect(() => { fibers.current?.focus(done ? -1 : pickedDay); }, [done, pickedDay, columns]);

  // "You're all set" is read out, and shown from the top.
  const title = useRef<HTMLHeadingElement>(null);
  const wasDone = useRef(done);
  useEffect(() => {
    if (done && !wasDone.current) { window.scrollTo({ top: 0 }); title.current?.focus({ preventScroll: true }); }
    wasDone.current = done;
  }, [done, zone]);

  // ---- what the buttons do ----
  function choose(iso: string, bead: HTMLElement, byKeyboard: boolean) {
    setPick(iso);
    setError(null);
    setNotice(null);
    // On a phone the form covers the bottom: bring the picked time above it.
    if (window.innerWidth <= 900) window.scrollBy({ top: bead.getBoundingClientRect().top - window.innerHeight * 0.22, behavior: "smooth" });
    if (byKeyboard) requestAnimationFrame(() => page.current?.querySelector<HTMLElement>("form input, form button")?.focus());
  }

  function finish(result: BookAnswer) {
    setAnswer(result);
    if (result.status === "booked") {
      setCall(result.call);
      setMoving(false);
      setPick(null);
      // Their own link from now on, so a reload still shows the call.
      window.history.replaceState(window.history.state, "", `/book/${result.call.uid}`);
      return;
    }
    if (result.times) { // the time is gone: show what is left
      setTimes(result.times);
      setPick(null);
      setNotice(t("problem.taken"));
    } else setError({ text: t(`problem.${result.status}`) });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pick || !zone || busy) return;
    if (moving && call) return start(async () => finish(await moveMyCall(call.uid, pick)));
    const name = who.name.trim(), email = who.email.trim();
    const field = !name ? "name" : !/^\S+@\S+\.\S+$/.test(email) ? "email" : null;
    if (field) {
      setError({ field, text: t(`problem.${field}`) });
      event.currentTarget.querySelector<HTMLInputElement>(`[name=${field}]`)?.focus();
      return;
    }
    const token = String(new FormData(event.currentTarget).get("cf-turnstile-response") ?? "");
    setError(null);
    start(async () => finish(await bookCall({ start: pick, name, email, timeZone: zone, token })));
  }

  const changeTime = () => start(async () => {
    const open = await timesToMove(call!.uid);
    if (!open?.length) return setNotice(t("problem.noTimes", { email: EMAIL }));
    setTimes(open); setWeek(0); setPick(null); setNotice(null); setAsking(false); setMoving(true);
  });
  const cancel = () => start(async () => {
    if (!(await cancelMyCall(call!.uid))) return setNotice(t("problem.failed"));
    // A fresh booking page, with the time they gave back open again.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load on purpose
    window.location.assign("/book?cancelled=1");
  });
  // Back from cancelling: say so once.
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("cancelled")) return;
    window.history.replaceState(window.history.state, "", "/book");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address is only known in the browser
    setNotice(t("cancelled"));
  }, [t]);

  if (gone) {
    return (
      <main className="bk">
        <Logo onDark />
        <div className="book alone">
          <section>
            <h1>{t("goneTitle")}</h1>
            <p className="lead">{t("goneText")}</p>
            {/* A plain link: the booking page must read the open times afresh. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <div className="row"><a className="primary" href="/book">{t("pickNew")}</a></div>
          </section>
        </div>
        <LegalLinks className="relative mt-auto pt-8" />
      </main>
    );
  }

  const nothingOpen = weeks !== null && weeks.list.length === 0 && !done;
  const problem = notice && <p className="lead" role="status">{notice}</p>;

  return (
    <main ref={page} className={`bk${done ? " finished" : ""}`}
      onPointerMove={(e) => { const o = canvas.current!.getBoundingClientRect(); fibers.current?.pointer(e.clientX - o.left, e.clientY - o.top, true); }}
      onPointerLeave={() => fibers.current?.pointer(-999, -999, false)}>
      <canvas ref={canvas} aria-hidden="true" />
      <Logo onDark />
      <div className={`book${nothingOpen ? " alone" : ""}`} aria-hidden={done || undefined}>
        <section aria-live="polite">
          {!pick || !zone ? (
            <>
              <h1>{nothingOpen ? t("fullTitle") : moving ? t("moveTitle") : t("title")}</h1>
              <p className="lead">{nothingOpen ? t("fullText", { email: EMAIL }) : moving && call ? t("moveLead", { when: when(call.starts) }) : t("lead")}</p>
              {!done && problem}
              {!nothingOpen && (
                <ul className="facts">
                  <Fact icon="clock">{t(call?.session ? "sessionLength" : "length", { minutes })}</Fact>
                  {!call?.address && <Fact icon="camera">{t("video")}</Fact>}
                  {zone && <Fact icon="globe">{t("zone", { zone: zoneName(zone, locale) })}</Fact>}
                </ul>
              )}
              {moving && <div className="row"><button type="button" className="quiet" onClick={() => setMoving(false)}>{t("keep")}</button></div>}
            </>
          ) : (
            <>
              <h1>{t("when", { day: word(pick, { weekday: "long" }), time: time(pick) })}</h1>
              <p className="lead">{t(call?.address ? "pickedOnsite" : "picked", { date: word(pick, { month: "long", day: "numeric" }), minutes })}</p>
              <form onSubmit={submit} noValidate>
                {!moving && (
                  <>
                    {(["name", "email"] as const).map((field) => (
                      <label key={field}>
                        {t(field)}
                        <input name={field} type={field === "email" ? "email" : "text"} autoComplete={field} maxLength={field === "name" ? 100 : 254}
                          value={who[field]} aria-invalid={error?.field === field || undefined}
                          onChange={(e) => { setWho({ ...who, [field]: e.target.value }); if (error?.field === field) setError(null); }} />
                      </label>
                    ))}
                    <TurnstileWidget onReady={setChecked} onFailed={setBlocked} resetOn={answer} />
                  </>
                )}
                {(error || (blocked && !moving)) && <p className="err" role="alert">{error?.text ?? t("problem.blocked", { email: EMAIL })}</p>}
                <div className="row">
                  <button className="primary" disabled={busy || (!moving && !checked)}>{busy ? t("working") : moving ? t("move") : t("submit")}</button>
                  <button type="button" className="quiet" onClick={() => { setPick(null); setError(null); }}>{t("back")}</button>
                </div>
              </form>
            </>
          )}
        </section>

        {!nothingOpen && (
          <section className="loom" aria-label={t("openTimes")}>
            {weeks && shown && (
              <>
                <header className="weekbar">
                  <h2>{t("week", { from: dayWord(shown.days[0].day, { month: "long", day: "numeric" }), to: dayWord(shown.days[shown.days.length - 1].day, { month: "long", day: "numeric" }) })}</h2>
                  <div>
                    <button type="button" className="round" aria-label={t("earlier")} disabled={week === 0} onClick={() => { setWeek(week - 1); setPick(null); }}>‹</button>
                    <button type="button" className="round" aria-label={t("later")} disabled={week >= weeks.list.length - 1} onClick={() => { setWeek(week + 1); setPick(null); }}>›</button>
                  </div>
                </header>
                {/* One row per hour; a time sits half an hour below the top line at the earliest. */}
                <div ref={strands} className={`strands${pick ? " picking" : ""}`} style={{ "--rows": weeks.toHour - weeks.fromHour + 0.5, "--cols": shown.days.length } as React.CSSProperties}>
                  <div className="hours">
                    {Array.from({ length: weeks.toHour - weeks.fromHour }, (_, i) => weeks.fromHour + i).map((h) => (
                      <span key={h} style={{ top: rowTop(h * 60, weeks.fromHour) }}>
                        {new Date(Date.UTC(2027, 0, 1, h)).toLocaleTimeString(locale, { timeZone: "UTC", hour: "numeric" })}
                      </span>
                    ))}
                  </div>
                  {shown.days.map((d, i) => (
                    <div key={d.day} className={`day${d.slots.length ? "" : " shut"}`}
                      onPointerEnter={() => { if (!pick) fibers.current?.focus(i, true); }} onPointerLeave={() => { if (!pick) fibers.current?.focus(-1); }}>
                      <h3>{dayWord(d.day, { weekday: "short" })}<b>{Number(d.day.slice(8))}</b></h3>
                      <div className="track">
                        {!d.slots.length && <span className="closed">{isHoliday(d.day) ? t("holiday") : t("full")}</span>}
                        {d.slots.map((s) => (
                          <button key={s.start} type="button" className="bead" style={{ top: rowTop(s.minute, weeks.fromHour) }}
                            aria-pressed={s.start === pick} aria-label={when(s.start)}
                            onClick={(e) => choose(s.start, e.currentTarget, e.detail === 0)}>
                            {time(s.start).replace(/\s*[AP]\.?\s?M\.?$/i, "")}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        )}
      </div>

      {done && zone && (
        <section className="done">
          <div className="ticket">
            <div className="when">{word(call.starts, { month: "long" })}</div>
            <div className="num">{word(call.starts, { day: "numeric" }).replace(/\D/g, "")}</div>
            <div className="when">{t("when", { day: word(call.starts, { weekday: "long" }), time: time(call.starts) })}</div>
            <h2 ref={title} tabIndex={-1}>{t("allSet", { name: call.name.split(/\s+/)[0] })}</h2>
            <p>{call.address ? t("allSetOnsite", { address: call.address, email: call.email }) : t(call.session ? "allSetSession" : "allSetText", { email: call.email })}</p>
            {problem}
            {call.meetUrl && <div className="row"><a className="primary" href={call.meetUrl} target="_blank" rel="noreferrer">{t("join")}</a></div>}
            <div className="row">
              <a className={call.meetUrl ? "quiet" : "primary"} href={googleLink(call, `${window.location.origin}/book/${call.uid}`)} target="_blank" rel="noreferrer">{t("addGoogle")}</a>
              <a className="quiet" href={`/book/${call.uid}/ics`} download>{t("addOther")}</a>
            </div>
            {call.session && <p>{t(call.canMove ? "sessionMove" : "sessionFixed", { email: EMAIL })}</p>}
            <div className="links">
              {asking ? (
                <>
                  <button type="button" disabled={busy} onClick={cancel}>{busy ? t("working") : t("cancelYes")}</button>
                  <button type="button" disabled={busy} onClick={() => setAsking(false)}>{t("cancelNo")}</button>
                </>
              ) : (
                <>
                  {call.canMove && <button type="button" disabled={busy} onClick={changeTime}>{busy ? t("working") : t("change")}</button>}
                  {!call.session && <button type="button" disabled={busy} onClick={() => setAsking(true)}>{t("cancel")}</button>}
                </>
              )}
            </div>
          </div>
        </section>
      )}
      <LegalLinks className="relative mt-auto pt-8" />
    </main>
  );
}

// How far down the column a time sits.
const rowTop = (minute: number, fromHour: number) => `calc(var(--h) * ${(minute - fromHour * 60 + 15) / 60})`;

// "Eastern Time"
const zoneName = (timeZone: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "longGeneric" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? timeZone;
