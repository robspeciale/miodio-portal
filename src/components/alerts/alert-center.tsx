"use client";
// The Notifications page (/alerts for clients, /team/alerts for the team):
// every notification, with tabs (All, Unread, Read, Archived), search, a type
// and a date filter, sorting, and changes to one or several at a time.
//
// The filters live in the address (?status=unread&type=billing), so a
// filtered list can be bookmarked and Back works. Changing one asks the
// server for the first part of the new list; scrolling loads the rest.
import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useFormatter, useTimeZone, useTranslations } from "next-intl";
import { KINDS } from "@/lib/notifications/routing";
import { fetchAlerts, onAlertsChanged, saveChange } from "@/lib/alerts/browser";
import {
  MAX_IDS, NO_FILTERS, PAGE_SIZE, RANGES, SORTS, STATUSES, addNew, applyChange, groupAlerts, putBack, writeFilters,
  type Action, type AlertPage, type AlertRow, type Filters, type GroupKey,
} from "@/lib/alerts/list";
import { Toast } from "@/components/ui/toast";
import { KindIcon, useWhenSeen } from "./bits";

type Props = {
  filters: Filters;          // from the address
  first: AlertPage | null;   // the first part of the list; null: could not be loaded
  unread: number;            // all unread ones, whatever the filters
  now: string;               // when the server drew the page (for "Today")
};

const control =
  "h-10 w-full rounded-lg border border-hair bg-surface-2 px-3 text-sm text-ink focus:border-blue focus:outline-none [&>option]:bg-bg";
const quiet = "rounded-lg border border-hair px-3 py-2 text-sm text-ink-2 hover:bg-surface-2 hover:text-ink disabled:opacity-50";

export function AlertCenter({ filters, first, unread, now }: Props) {
  const t = useTranslations("alerts.page");
  const kinds = useTranslations("notifications.kinds");
  const timeZone = useTimeZone() ?? "America/New_York";
  const router = useRouter();
  const pathname = usePathname();
  const [waiting, startTransition] = useTransition();

  const [items, setItems] = useState<AlertRow[]>(first?.items ?? []);
  const [next, setNext] = useState(first?.next ?? null);
  const [loading, setLoading] = useState<"no" | "yes" | "failed">("no");
  const [count, setCount] = useState(unread);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState(false);
  // The pop-up after archiving, with what "Undo" brings back.
  const [done, setDone] = useState<{ n: number; action: Action; rows: AlertRow[] } | null>(null);

  // What is chosen right now (at once, before the server has answered), and
  // the words in the search box.
  const [chosen, setChosen] = useState(filters);
  const [words, setWords] = useState(filters.q);

  // The server sent a new list: start over with it.
  const [shown, setShown] = useState(first);
  if (shown !== first) {
    setShown(first);
    setItems(first?.items ?? []);
    setNext(first?.next ?? null);
    setLoading("no");
    setCount(unread);
    setPicked(new Set());
    setFailed(false);
    // The address was changed by something else (the Back button, a link).
    if (writeFilters(filters).toString() !== writeFilters(chosen).toString() && !waiting) {
      setChosen(filters);
      setWords(filters.q);
    }
  }
  // Which list is on the screen, so an answer for an older one is dropped.
  const current = useRef(first);
  useEffect(() => { current.current = first; }, [first]);

  const choose = (change: Partial<Filters>) => {
    const f = { ...chosen, ...change };
    setChosen(f);
    setDone(null);
    const query = writeFilters(f).toString();
    startTransition(() => router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }));
  };

  // The search box: look a moment after typing stops.
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(typing.current), []);
  const search = (text: string, wait = 350) => {
    setWords(text);
    clearTimeout(typing.current);
    typing.current = setTimeout(() => { if (text.trim() !== chosen.q) choose({ q: text.trim() }); }, wait);
  };
  const clearAll = () => { clearTimeout(typing.current); setWords(""); choose({ ...NO_FILTERS, status: chosen.status }); };

  // Loads the next part of the list.
  const more = async () => {
    const list = current.current;
    setLoading("yes");
    try {
      const part = await fetchAlerts(filters, PAGE_SIZE, next);
      if (current.current !== list) return;
      setItems((have) => addNew(have, part.items));
      setNext(part.next);
      setLoading("no");
    } catch {
      if (current.current === list) setLoading("failed");
    }
  };
  const end = useWhenSeen(() => void more(), next !== null && loading === "no" && !waiting, items.length);

  // Something was read or archived, here or in the bell's dropdown.
  useEffect(() => onAlertsChanged((c) => {
    setItems((have) => applyChange(have, c, filters.status, new Date().toISOString()));
    if (c.unread !== null) setCount(c.unread);
  }), [filters.status]);

  // Saves a change to these rows, as many at a time as the server takes.
  // Returns how many were saved, counted from the first; stops at a failure.
  const saveRows = async (action: Action, rows: AlertRow[]) => {
    for (let i = 0; i < rows.length; i += MAX_IDS) {
      if (!(await saveChange({ action, ids: rows.slice(i, i + MAX_IDS).map((a) => a.id) }))) return i;
    }
    return rows.length;
  };

  // Saves a change to these notifications (null: mark every one read).
  const change = async (action: Action, rows: AlertRow[] | null) => {
    setDone(null);
    const saved = rows ? (await saveRows(action, rows)) === rows.length : await saveChange({ action, ids: null });
    setFailed(!saved);
    if (!saved) return;
    setPicked(new Set());
    if (rows && (action === "archive" || action === "restore")) setDone({ n: rows.length, action, rows });
  };
  const undo = async () => {
    if (!done) return;
    const { action, rows } = done;
    setDone(null);
    const n = await saveRows(action === "archive" ? "restore" : "archive", rows);
    setFailed(n < rows.length);
    if (n) setItems((have) => putBack(have, rows.slice(0, n), filters.sort));
  };

  const toggle = (id: string) => setPicked((have) => {
    const out = new Set(have);
    if (!out.delete(id)) out.add(id);
    return out;
  });
  const chosenRows = items.filter((a) => picked.has(a.id));
  const allPicked = items.length > 0 && chosenRows.length === items.length;
  const archived = filters.status === "archived";
  const filtered = chosen.kind !== "all" || chosen.range !== "any" || chosen.q !== "" || chosen.sort !== "newest";
  const groups = groupAlerts(items, filters.sort, new Date(now), timeZone);

  return (
    <section className="flex flex-col gap-4">
      {/* The tabs, and the two things that are not about one notification. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label={t("show")} className="flex w-full rounded-xl border border-hair bg-surface p-1 sm:w-auto">
          {STATUSES.map((s) => (
            <button key={s} type="button" aria-pressed={chosen.status === s} onClick={() => choose({ status: s })}
              className={`flex-1 rounded-lg px-2 py-2 text-sm font-medium whitespace-nowrap sm:px-3.5 ${
                chosen.status === s ? "bg-blue text-white" : "text-ink-2 hover:text-ink"}`}>
              {t(`status.${s}`)}
              {s === "unread" && count > 0 && <span className="ml-1.5 font-mono text-xs" data-testid="unread-count">{count}</span>}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <button type="button" disabled={count === 0} onClick={() => void change("read", null)} className={quiet}>{t("markAllRead")}</button>
          <Link href="/account/notifications" className="py-2 text-sm text-ice hover:underline">{t("settings")}</Link>
        </div>
      </div>

      {/* Search, filters and order. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
        <label className="relative col-span-2 md:col-span-1">
          <span className="sr-only">{t("search")}</span>
          <svg aria-hidden="true" viewBox="0 0 20 20" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3"
            fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3.5 3.5" />
          </svg>
          <input type="search" value={words} maxLength={80} placeholder={t("search")}
            onChange={(e) => search(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") search(words, 0); }}
            className={`${control} pl-9 placeholder:text-ink-3`} />
        </label>
        <select aria-label={t("type")} value={chosen.kind} onChange={(e) => choose({ kind: e.target.value as Filters["kind"] })} className={control}>
          <option value="all">{t("allTypes")}</option>
          {KINDS.map((k) => <option key={k} value={k}>{kinds(k)}</option>)}
        </select>
        <select aria-label={t("date")} value={chosen.range} onChange={(e) => choose({ range: e.target.value as Filters["range"] })} className={control}>
          {RANGES.map((r) => <option key={r} value={r}>{t(`ranges.${r}`)}</option>)}
        </select>
        <select aria-label={t("sort")} value={chosen.sort} onChange={(e) => choose({ sort: e.target.value as Filters["sort"] })}
          className={`${control} max-md:col-span-2`}>
          {SORTS.map((s) => <option key={s} value={s}>{t(`sorts.${s}`)}</option>)}
        </select>
      </div>

      {failed && <p role="alert" className="rounded-xl border border-red/40 px-4 py-3 text-sm text-red">{t("saveFailed")}</p>}
      {!first && <p role="alert" className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("loadFailed")}</p>}

      <div aria-busy={waiting} className={`flex flex-col gap-4 transition-opacity ${waiting ? "opacity-50" : ""}`}>
        {(items.length > 0 || filtered) && (
          <div className="flex min-h-6 items-center justify-between gap-3 px-1 text-sm text-ink-2">
            {items.length > 0 ? (
              <label className="flex cursor-pointer items-center gap-3 py-1 sm:pl-3">
                <Checkbox checked={allPicked} some={chosenRows.length > 0} onChange={() => setPicked(allPicked ? new Set() : new Set(items.map((a) => a.id)))} />
                {t("selectAll")}
              </label>
            ) : <span />}
            {filtered && <button type="button" onClick={clearAll} className="py-1 text-ice hover:underline">{t("clearFilters")}</button>}
          </div>
        )}

        {first && items.length === 0 && next === null && (
          <p className="rounded-2xl border border-hair bg-surface px-6 py-10 text-center text-ink-2" data-testid="alert-empty">
            {filtered && !(filters.sort !== "newest" && filters.kind === "all" && filters.range === "any" && !filters.q)
              ? t("noMatch") : t(`emptyIn.${filters.status}`)}
          </p>
        )}

        {groups.map((g) => (
          <div key={g.key} className="flex flex-col gap-2">
            <h2 className="px-1 font-mono text-xs tracking-widest text-ink-3 uppercase">{t(`groups.${g.key}`)}</h2>
            <ul className="overflow-hidden rounded-2xl border border-hair bg-surface" data-testid="alert-list">
              {g.items.map((a) => (
                <Item key={a.id} alert={a} group={g.key} picked={picked.has(a.id)} onPick={() => toggle(a.id)}
                  onOpen={() => { if (!a.readAt) void saveChange({ action: "read", ids: [a.id] }); }}
                  onChange={(action) => void change(action, [a])} />
              ))}
            </ul>
          </div>
        ))}

        {loading === "failed" && (
          <p role="alert" className="flex items-center justify-center gap-3 py-2 text-sm text-ink-2">
            {t("moreFailed")}
            <button type="button" onClick={() => void more()} className={quiet}>{t("tryAgain")}</button>
          </p>
        )}
        {loading === "yes" && <p role="status" className="py-2 text-center text-sm text-ink-3">{t("loading")}</p>}
        {next === null && items.length > PAGE_SIZE && <p className="py-2 text-center text-sm text-ink-3">{t("end")}</p>}
        <div ref={end} className="h-px" />
      </div>

      {/* What to do with the ones that are ticked. It floats at the bottom, so
          it is in reach however far down the list you are; on phones it sits
          above the row of tabs. */}
      {chosenRows.length > 0 && (
        <div role="group" aria-label={t("withSelected")} data-testid="alert-actions"
          className="fixed inset-x-2 bottom-24 z-30 mx-auto flex w-fit max-w-[calc(100vw-1rem)] flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-hair bg-bg p-2 shadow-2xl lg:bottom-6">
          <span className="px-2 text-sm font-medium" aria-live="polite">{t("selected", { count: chosenRows.length })}</span>
          {chosenRows.some((a) => !a.readAt) && <button type="button" onClick={() => void change("read", chosenRows)} className={quiet}>{t("markRead")}</button>}
          {chosenRows.some((a) => a.readAt) && <button type="button" onClick={() => void change("unread", chosenRows)} className={quiet}>{t("markUnread")}</button>}
          <button type="button" onClick={() => void change(archived ? "restore" : "archive", chosenRows)} className={quiet}>
            {archived ? t("restore") : t("archive")}
          </button>
          <button type="button" onClick={() => setPicked(new Set())} className="rounded-lg px-3 py-2 text-sm text-ink-3 hover:text-ink">{t("cancel")}</button>
        </div>
      )}

      {done && (
        <Toast key={done.rows[0].id + done.action} clear={[]} testId="alert-done">
          {t(done.action === "archive" ? "archivedDone" : "restoredDone", { count: done.n })}{" "}
          <button type="button" onClick={() => void undo()} className="font-medium text-blue hover:underline">{t("undo")}</button>
        </Toast>
      )}
    </section>
  );
}

// A tick box that can also show "some, not all".
function Checkbox({ checked, some = false, label, onChange }: { checked: boolean; some?: boolean; label?: string; onChange: () => void }) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { if (box.current) box.current.indeterminate = some && !checked; }, [some, checked]);
  return <input ref={box} type="checkbox" checked={checked} onChange={onChange} aria-label={label} className="size-[18px] shrink-0 cursor-pointer accent-blue" />;
}

type ItemProps = {
  alert: AlertRow;
  group: GroupKey;
  picked: boolean;
  onPick: () => void;
  onOpen: () => void;
  onChange: (action: Action) => void;
};

// One notification: a tick box, what happened (pressing it opens its page and
// marks it read), and two small buttons.
function Item({ alert: a, group, picked, onPick, onOpen, onChange }: ItemProps) {
  const t = useTranslations("alerts.page");
  const kinds = useTranslations("notifications.kinds");
  const format = useFormatter();
  // Under "Today" and "Yesterday" the time is enough.
  const when = format.dateTime(new Date(a.createdAt),
    group === "today" || group === "yesterday" ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" });
  const words = (
    <>
      <span className={`block ${a.readAt ? "text-ink-2" : "font-medium text-ink"}`}>
        {!a.readAt && <span className="sr-only">{t("unreadMark")} </span>}
        {a.title}
      </span>
      {a.body && <span className="mt-0.5 block text-sm text-ink-2">{a.body}</span>}
      <span className="mt-1.5 flex flex-wrap gap-x-2 text-xs text-ink-3">
        <span>{kinds(a.kind)}</span><span aria-hidden="true">·</span><time dateTime={a.createdAt}>{when}</time>
      </span>
    </>
  );
  const small = "grid size-10 place-items-center rounded-lg text-ink-3 hover:bg-surface-2 hover:text-ink sm:size-9";
  const readLabel = a.readAt ? t("markUnread") : t("markRead");
  const boxLabel = a.archivedAt ? t("restore") : t("archive");
  return (
    <li data-testid="alert-item"
      className={`relative flex items-start gap-3 border-b border-hair py-3.5 pr-2 pl-4 last:border-b-0 ${picked ? "bg-blue/10" : a.readAt ? "" : "bg-surface-2"}`}>
      {/* A blue edge marks the unread ones. */}
      {!a.readAt && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1 bg-blue" />}
      {/* The label makes the whole corner tappable, not only the small box. */}
      <label className="-m-2 cursor-pointer p-2 pt-4">
        <Checkbox checked={picked} label={t("selectOne", { title: a.title })} onChange={onPick} />
      </label>
      <span className="max-sm:hidden"><KindIcon kind={a.kind} unread={!a.readAt} /></span>
      {a.link
        ? <Link href={a.link} onClick={onOpen} className="min-w-0 flex-1 hover:[&>span:first-child]:underline">{words}</Link>
        : <div className="min-w-0 flex-1">{words}</div>}
      <div className="flex shrink-0 max-sm:flex-col">
        <button type="button" onClick={() => onChange(a.readAt ? "unread" : "read")} aria-label={readLabel} title={readLabel} className={small}>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
            {a.readAt
              ? <><path d="M20 11v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h9" /><path d="m4.5 8 7.5 5.5 3-2.2" /><circle cx="19" cy="6" r="2.5" fill="currentColor" stroke="none" /></>
              : <><path d="M4 10.5 12 5l8 5.5V18a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" /><path d="m4.5 11 7.5 5 7.5-5" /></>}
          </svg>
        </button>
        <button type="button" onClick={() => onChange(a.archivedAt ? "restore" : "archive")} aria-label={boxLabel} title={boxLabel} className={small}>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 5h16v4H4zM5.5 9v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9" />
            {a.archivedAt ? <path d="M12 16.5v-5m-2.2 2L12 11.3l2.2 2.2" /> : <path d="M12 11.5v5m-2.2-2 2.2 2.2 2.2-2.2" />}
          </svg>
        </button>
      </div>
    </li>
  );
}
