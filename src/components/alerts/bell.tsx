"use client";
// The bell in the top bar (client and team portals). It shows how many
// notifications are unread and opens a dropdown with the latest ones, unread
// ones first. Scrolling down in the dropdown loads older ones; "View all"
// opens the Notifications page, with its filters.
//
// The number keeps itself up to date: it asks once a minute while the portal
// is on the screen, and right away when the person comes back to the tab.
//
// It closes on Escape, a press anywhere else, moving on with the Tab key, or
// opening something in it. On phones it is as wide as the screen.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { fetchAlerts, fetchUnread, onAlertsChanged, saveChange } from "@/lib/alerts/browser";
import { BELL_SIZE, NO_FILTERS, addNew, applyChange, putOnTop, type AlertRow, type OpenList } from "@/lib/alerts/list";
import { KindIcon, useWhenSeen } from "./bits";

// How often the number is checked, in milliseconds.
const CHECK_EVERY = 60_000;
const LIST = { ...NO_FILTERS, sort: "unread" } as const;

export function AlertBell({ href, unread }: { href: "/alerts" | "/team/alerts"; unread: number }) {
  const t = useTranslations("alerts.bell");
  const pathname = usePathname();

  // The number: starts with the one the page came with, then follows the
  // checks below. When the server sends a newer one, that one wins.
  const [count, setCount] = useState(unread);
  const [sent, setSent] = useState(unread);
  if (sent !== unread) { setSent(unread); setCount(unread); }

  // Which page the dropdown was opened on, or null while it is closed, so
  // going to another page closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let last = Date.now();
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      last = Date.now();
      const now = await fetchUnread();
      if (now !== null) setCount(now);
    };
    const timer = setInterval(check, CHECK_EVERY);
    // Back on this tab: check now, unless that was just done.
    const onShow = () => { if (Date.now() - last > 5_000) void check(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onShow); };
  }, []);

  // Something was read or archived, here or on the Notifications page.
  useEffect(() => onAlertsChanged((c) => { if (c.unread !== null) setCount(c.unread); }), []);

  useEffect(() => {
    if (!open) return;
    const onPress = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpenOn(null); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpenOn(null); button.current?.focus(); } };
    document.addEventListener("pointerdown", onPress);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPress);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    // On phones the box takes no part in the layout ("static"), so the
    // dropdown lines up with the whole top bar instead of with the bell.
    <div ref={box} className="shrink-0 sm:relative"
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpenOn(null); }}>
      <button ref={button} type="button" onClick={() => setOpenOn(open ? null : pathname)}
        aria-label={count ? t("labelUnread", { count }) : t("label")} aria-expanded={open} aria-controls="alert-panel"
        data-testid="alert-bell"
        className={`relative grid size-10 place-items-center rounded-full border bg-surface hover:border-ink-3 hover:text-ink ${
          open ? "border-blue text-ink" : "border-hair text-ink-2"}`}>
        <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z" />
          <path d="M10 20a2 2 0 0 0 4 0" />
        </svg>
        {count > 0 && (
          <span aria-hidden="true"
            className="absolute -top-1 -right-1 min-w-5 rounded-full bg-blue px-1.5 text-center font-mono text-[11px] leading-5 text-white">
            {/* Big numbers are shortened; the full count is in the label. */}
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>
      {open && <Panel href={href} count={count} onCount={setCount} close={() => setOpenOn(null)} />}
    </div>
  );
}

type PanelProps = {
  href: string;                        // the Notifications page
  count: number;                       // unread now
  onCount: (unread: number) => void;   // a list came with a fresh number
  close: () => void;
};

// The dropdown itself. It is made anew each time it opens, so it always
// starts with the latest notifications.
function Panel({ href, count, onCount, close }: PanelProps) {
  const t = useTranslations("alerts.bell");
  const page = useTranslations("alerts.page");
  const router = useRouter();
  const pathname = usePathname();
  const [{ items, next }, setList] = useState<OpenList>({ items: [], next: null });
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [notSaved, setNotSaved] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);

  // Asks for the part after "after" (null: the first) and adds it to the end.
  const load = useCallback((after: string | null, signal?: AbortSignal) =>
    fetchAlerts(LIST, BELL_SIZE, after, signal).then(
      (part) => {
        if (signal?.aborted) return;
        setList((have) => {
          if (!after) return { items: part.items, next: part.next };
          // The list started again meanwhile: this part no longer follows it.
          if (have.next !== after) return have;
          return { items: addNew(have.items, part.items), next: part.next };
        });
        setState("ready");
        onCount(part.unread);
      },
      () => { if (!signal?.aborted) setState("failed"); },
    ), [onCount]);

  useEffect(() => {
    const ctrl = new AbortController();
    void load(null, ctrl.signal);
    return () => ctrl.abort();
  }, [load]);

  // The number went up while the dropdown is open: put the new ones on top.
  const lastCount = useRef(count);
  useEffect(() => {
    const more = count > lastCount.current;
    lastCount.current = count;
    if (!more || state !== "ready") return;
    const ctrl = new AbortController();
    fetchAlerts(LIST, BELL_SIZE, null, ctrl.signal)
      .then((part) => setList((have) => putOnTop(have, { items: part.items, next: part.next })))
      .catch(() => {}); // the next check tries again
    return () => ctrl.abort();
  }, [count, state]);

  useEffect(() => onAlertsChanged((c) =>
    setList((have) => ({ ...have, items: applyChange(have.items, c, "all", new Date().toISOString()) }))), []);

  const more = () => { setState("loading"); void load(next); };
  const end = useWhenSeen(more, state === "ready" && next !== null, items.length, scroller);

  const save = async (ids: string[] | null) => setNotSaved(!(await saveChange({ action: "read", ids })));
  const openItem = (a: AlertRow) => {
    if (!a.readAt) void saveChange({ action: "read", ids: [a.id] });
    // Already on that page: draw it again, so what is new shows.
    if (a.link === pathname) router.refresh();
    close();
  };

  return (
    <div id="alert-panel" role="group" aria-label={t("label")} data-testid="alert-panel"
      // Under the top bar. Never taller than the screen, and on phones it
      // stops above the row of tabs at the bottom.
      className="absolute inset-x-2 top-full z-50 mt-2 flex max-h-[calc(100dvh-10rem)] flex-col overflow-hidden rounded-2xl border border-hair bg-bg shadow-2xl sm:inset-x-auto sm:right-0 sm:mt-2.5 sm:w-[400px] lg:max-h-[min(36rem,calc(100dvh-5.5rem))]">
      <div className="flex items-center gap-2 border-b border-hair py-2.5 pr-2 pl-4">
        <h2 className="mr-auto font-display font-semibold tracking-tight">{t("label")}</h2>
        {count > 0 && (
          <button type="button" onClick={() => void save(null)}
            className="rounded-lg px-2 py-2 text-sm font-medium text-blue hover:bg-surface-2">
            {page("markAllRead")}
          </button>
        )}
        <Link href="/account/notifications" onClick={close} aria-label={page("settings")} title={page("settings")}
          className="grid size-10 place-items-center rounded-lg text-ink-2 hover:bg-surface-2 hover:text-ink sm:size-9">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={1.7}
            strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </Link>
      </div>

      {notSaved && <p role="alert" className="border-b border-hair px-4 py-2.5 text-sm text-red">{page("saveFailed")}</p>}

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {items.length > 0 && (
          <ul>
            {items.map((a) => <Item key={a.id} alert={a} onOpen={() => openItem(a)} onRead={() => void save([a.id])} />)}
          </ul>
        )}
        {state === "ready" && items.length === 0 && <p className="px-6 py-12 text-center text-sm text-ink-2">{page("emptyIn.all")}</p>}
        {state === "loading" && (
          <p role="status" className={`px-4 text-center text-sm text-ink-3 ${items.length ? "py-4" : "py-12"}`}>{page("loading")}</p>
        )}
        {state === "failed" && (
          <div role="alert" className="flex flex-col items-center gap-3 px-6 py-8 text-center text-sm text-ink-2">
            {page("loadFailed")}
            <button type="button" onClick={() => { setState("loading"); void load(items.length ? next : null); }}
              className="rounded-lg border border-hair px-3 py-1.5 hover:bg-surface-2">
              {page("tryAgain")}
            </button>
          </div>
        )}
        <div ref={end} className="h-px" />
      </div>

      <Link href={href} onClick={close}
        className="border-t border-hair px-4 py-3 text-center text-sm font-medium text-blue hover:bg-surface-2">
        {t("viewAll")}
      </Link>
    </div>
  );
}

// One line: pressing it marks it read and opens its page. The blue dot marks
// it read without opening.
function Item({ alert: a, onOpen, onRead }: { alert: AlertRow; onOpen: () => void; onRead: () => void }) {
  const page = useTranslations("alerts.page");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const inside = (
    <>
      <KindIcon kind={a.kind} unread={!a.readAt} />
      <span className="min-w-0 flex-1">
        <span className={`block text-sm ${a.readAt ? "text-ink-2" : "font-medium text-ink"}`}>
          {!a.readAt && <span className="sr-only">{page("unreadMark")} </span>}
          {a.title}
        </span>
        {a.body && <span className="mt-0.5 line-clamp-2 block text-[13px] text-ink-3">{a.body}</span>}
        <time dateTime={a.createdAt} className="mt-1 block text-xs text-ink-3">{format.relativeTime(new Date(a.createdAt), now)}</time>
      </span>
    </>
  );
  const look = "flex min-w-0 flex-1 items-start gap-3 py-3 pr-1 pl-4 text-left";
  return (
    <li data-testid="alert-panel-item"
      className={`flex items-stretch border-b border-hair last:border-b-0 hover:bg-surface-2 ${a.readAt ? "" : "bg-surface"}`}>
      {a.link
        ? <Link href={a.link} onClick={onOpen} className={look}>{inside}</Link>
        : <button type="button" onClick={onRead} className={look}>{inside}</button>}
      {a.readAt ? <span className="w-10 shrink-0" /> : (
        <button type="button" onClick={onRead} aria-label={page("markReadOne", { title: a.title })} title={page("markRead")}
          className="group/dot grid w-10 shrink-0 place-items-center">
          <span className="size-2.5 rounded-full bg-blue ring-blue/30 group-hover/dot:ring-4" />
        </button>
      )}
    </li>
  );
}
