// /team/data-retention (superadmins: retention.manage), a tab of the
// Settings page. The plan's Data
// retention screen: how long each kind of data is kept, what is coming up
// for deletion and whether its warning has gone out, the clients and
// referrers (partners, client referral programs) on hold, and what the last
// runs did. From here a superadmin changes a period, puts a client or a
// referrer on hold or lifts it, pauses all deletion, asks for an
// early deletion, runs the job now, and builds a company export.
// Every change asks for a fresh two-factor code (the database checks it)
// and writes an audit entry. Admins (data.export without retention.manage)
// see only the export panel.
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { readRetentionNotices } from "@/lib/retention/notices";
import { chatCleanup, isPaused, listCompanies, listExports, listHolds, listNotices, listPeriods, listReferrers, listRuns, listTaxFilings,
  recordsOverview } from "@/lib/retention/queries";
import { liftHoldAction, requestEarlyAction, runNowAction, setChatCleanupAction, setHoldAction, setPausedAction, setPeriodAction,
  setReferrerHoldAction, setTaxFilingAction } from "@/lib/retention/actions";
import { ExportPanel } from "@/components/retention/export-panel";
import { Empty, Field, PageHeader, Panel, Pill, buttonDanger, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { SettingsHead } from "@/components/team/settings-head";
import { Toast } from "@/components/ui/toast";
import { DateField } from "@/components/ui/date-field";

export default async function DataRetentionPage({ searchParams }: PageProps<"/team/data-retention">) {
  await guardPage("/team/data-retention");
  const t = await getTranslations("retention");
  const [manage, exportRight] = await Promise.all([can("retention.manage"), can("data.export")]);
  if (!manage && !exportRight) {
    return <><SettingsHead current="retention" /><Panel><p className="text-sm text-ink-2">{t("notAllowed")}</p></Panel></>;
  }
  const notices = readRetentionNotices(await searchParams);
  // Done: a pop-up. A problem: a red bar that stays.
  const noticeBar = notices.error ? (
    <p role="alert" className="mb-5 rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">
      {t(`notices.error.${notices.error}`)}
    </p>
  ) : notices.ok ? <Toast>{t(`notices.ok.${notices.ok}`)}</Toast> : null;
  if (!manage) {
    const [companies, exports] = await Promise.all([listCompanies(), listExports()]);
    return (
      <>
        <SettingsHead current="retention" />
        <PageHeader section title={t("export.title")} />
        {noticeBar}
        <Panel id="export"><ExportPanel exports={exports} back="/team/data-retention" companies={companies} /></Panel>
      </>
    );
  }
  const format = await getFormatter();
  const day = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });
  const dateTime = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const [periods, { pending, recent }, holds, runs, paused, companies, exports, referrers, chats, filings, records] = await Promise.all([
    listPeriods(), listNotices(), listHolds(), listRuns(), isPaused(), listCompanies(), listExports(), listReferrers(), chatCleanup(),
    listTaxFilings(), recordsOverview(),
  ]);
  const held = new Set(holds.flatMap((h) => [h.org_id, h.referrer_id]));
  const referrersNotHeld = referrers.filter((r) => !held.has(r.id));
  const notHeld = companies.filter((c) => !held.has(c.id));
  const closed = companies.filter((c) => c.status !== "client" && !held.has(c.id));
  const total = (counts: Record<string, number>) => Object.values(counts ?? {}).reduce((a, b) => a + (Number(b) || 0), 0);

  return (
    <>
      <SettingsHead current="retention" />
      <PageHeader section title={t("title")} summary={t("summary")}
        right={
          <div className="flex flex-wrap items-center gap-2">
            {paused && <Pill tone="amber">{t("pausedPill")}</Pill>}
            <form action={setPausedAction}>
              <input type="hidden" name="paused" value={paused ? "false" : "true"} />
              <button type="submit" className={paused ? buttonSecondary : buttonDanger}>{paused ? t("resume") : t("pause")}</button>
            </form>
            <form action={runNowAction}>
              <button type="submit" className={buttonPrimary}>{t("runNow")}</button>
            </form>
          </div>
        } />

      {noticeBar}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          {/* What is coming up, and whether its warning went out. */}
          <Panel title={t("upcoming.title")} pill={<Pill tone={pending.length ? "amber" : "neutral"}>{pending.length}</Pill>}>
            {pending.length === 0 ? <Empty>{t("upcoming.none")}</Empty> : (
              <div className="overflow-x-auto">
                {/* Scrolls sideways on its own if a phone is too narrow for every column. */}
              <table className="w-full text-left text-sm">
                <thead className="font-mono text-[11px] uppercase tracking-widest text-ink-3">
                  <tr><th className="py-1.5">{t("upcoming.company")}</th><th>{t("upcoming.class")}</th>
                    <th>{t("upcoming.deletes")}</th><th>{t("upcoming.warning")}</th></tr>
                </thead>
                <tbody className="divide-y divide-hair">
                  {pending.map((n) => (
                    <tr key={n.id} data-testid="retention-upcoming">
                      <td className="py-2">{n.org_name ?? t("someCompany")}{n.early && <> <Pill tone="ice">{t("upcoming.early")}</Pill></>}</td>
                      <td>{t(`classes.${n.class as "records"}.name`)}{n.item_name && <span className="text-ink-3"> · {n.item_name}</span>}</td>
                      <td className="font-mono">{day(n.delete_after)}</td>
                      <td>{n.sent_at ? <Pill tone="mint">{t("upcoming.sent", { date: day(n.sent_at) })}</Pill>
                        : <Pill tone="amber">{t("upcoming.notSent")}</Pill>}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Panel>

          {/* How long each kind of data is kept. */}
          <Panel title={t("periods.title")}>
            <p className="mb-3 text-xs text-ink-3">{t("periods.rule")}</p>
            <ul className="flex flex-col divide-y divide-hair">
              {periods.map((p) => (
                <li key={p.class} className="flex flex-wrap items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{t(`classes.${p.class}.name`)}</p>
                    <p className="text-xs text-ink-3">{t(`classes.${p.class}.what`)}</p>
                    {p.next && <p className="text-xs text-amber">{t("periods.next", { days: p.next.days, date: day(p.next.from) })}</p>}
                  </div>
                  <form action={setPeriodAction} className="flex items-center gap-2">
                    <input type="hidden" name="class" value={p.class} />
                    <input name="days" defaultValue={p.days ?? ""} inputMode="numeric" aria-label={t("periods.daysLabel")}
                      className={`${input} w-24 font-mono`} required />
                    <span className="text-xs text-ink-3">{t("periods.days")}</span>
                    <button type="submit" className={buttonSecondary}>{t("periods.save")}</button>
                  </form>
                </li>
              ))}
            </ul>
          </Panel>

          {/* What the last runs did. */}
          <Panel title={t("runs.title")}>
            {runs.length === 0 ? <Empty>{t("runs.none")}</Empty> : (
              <ul className="flex flex-col divide-y divide-hair text-sm">
                {runs.map((r) => (
                  <li key={r.id} className="flex flex-col gap-1 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono">{dateTime(r.started_at)}</span>
                      <Pill tone={r.status === "ok" ? "mint" : r.status === "failed" ? "red" : r.status === "paused" ? "amber" : "neutral"}>
                        {t(`runs.status.${r.status as "ok"}`)}</Pill>
                      <span className="text-ink-3">{t(`runs.trigger.${r.trigger as "cron"}`)}</span>
                      <span className="ml-auto text-ink-2">{t("runs.summary", { notices: r.notices, rows: total(r.counts) })}</span>
                    </div>
                    {Object.keys(r.counts ?? {}).length > 0 && (
                      <p className="text-xs text-ink-3">{Object.entries(r.counts).map(([k, v]) => `${k} ${v}`).join(" · ")}</p>
                    )}
                    {(r.errors ?? []).length > 0 && (
                      <p className="text-xs text-red">{r.errors.map((e) => `${e.step}: ${e.code}`).join(" · ")}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {recent.length > 0 && (
              <>
                <h3 className="mb-2 mt-5 text-sm font-medium">{t("runs.recentDeletions")}</h3>
                <ul className="flex flex-col gap-1 text-sm text-ink-2">
                  {recent.map((n) => (
                    <li key={n.id}>{t("runs.deletion", { company: n.org_name ?? t("someCompany"),
                      what: t(`classes.${n.class as "records"}.name`), date: day(n.done_at ?? n.delete_after), rows: total(n.counts) })}</li>
                  ))}
                </ul>
              </>
            )}
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          {/* Website chats with no account: the count first, then the switch. */}
          {chats && (
            <Panel title={t("chats.title")} pill={<Pill tone={chats.on ? "mint" : "amber"}>{t(chats.on ? "chats.on" : "chats.off")}</Pill>}>
              <p className="text-sm text-ink-2">{t("chats.rule")}</p>
              <p className="mt-3 text-sm font-medium" data-testid="chats-to-delete">
                {t("chats.toDelete", { count: chats.to_delete })}{" "}
                {chats.to_delete > 0 && t("chats.withContact", { count: chats.with_contact })}{" "}
                {chats.oldest && t("chats.oldest", { date: day(chats.oldest) })}
              </p>
              <p className="mt-1 text-sm text-ink-2">{t("chats.kept", { count: chats.kept_old })}</p>
              <form action={setChatCleanupAction} className="mt-4 flex flex-col gap-2">
                <input type="hidden" name="on" value={chats.on ? "false" : "true"} />
                <div><button type="submit" className={chats.on ? buttonSecondary : buttonDanger}>{t(chats.on ? "chats.turnOff" : "chats.turnOn")}</button></div>
                {!chats.on && <p className="text-xs text-ink-3">{t("chats.warning")}</p>}
              </form>
            </Panel>
          )}

          {/* Our own tax filing dates: records wait for them. */}
          <Panel title={t("filings.title")} id="filings">
            <p className="text-sm text-ink-2">{t("filings.rule")}</p>
            {records.length > 0 && (
              <ul className="mt-3 flex flex-col divide-y divide-hair text-sm">
                {records.map((r) => (
                  <li key={r.org_id} data-testid="records-row" className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{r.org_name}</p>
                      <p className="text-xs text-ink-3">
                        {t("filings.ended", { date: day(r.work_ended_at) })}{" · "}
                        {r.last_payment_at ? t("filings.lastPayment", { date: day(r.last_payment_at) }) : t("filings.noPayment")}
                      </p>
                    </div>
                    {r.due_at ? <span className="font-mono">{t("filings.due", { date: day(r.due_at) })}</span>
                      : <Pill tone="amber">{t("filings.missing", { year: String(r.tax_year) })}</Pill>}
                  </li>
                ))}
              </ul>
            )}
            {filings.length > 0 && (
              <ul className="mt-3 flex flex-col divide-y divide-hair border-t border-hair text-sm">
                {filings.map((f) => (
                  <li key={f.tax_year} data-testid="tax-filing" className="flex items-center gap-3 py-2">
                    {/* A plain date (no time), so it is read as UTC and never slips a day. */}
                    <span className="flex-1">{t("filings.filed", { year: String(f.tax_year),
                      date: format.dateTime(new Date(f.filed_on), { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) })}</span>
                    <form action={setTaxFilingAction}>
                      <input type="hidden" name="year" value={f.tax_year} />
                      <input type="hidden" name="on" value="" />
                      <button type="submit" aria-label={t("filings.removeLabel", { year: String(f.tax_year) })} className={buttonSecondary}>{t("filings.remove")}</button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
            <form action={setTaxFilingAction} className="mt-4 flex flex-col gap-3">
              <Field label={t("filings.year")}>
                <input name="year" required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} className={`${input} font-mono`} />
              </Field>
              <Field label={t("filings.on")}>
                <DateField name="on" required className={input} />
              </Field>
              <div><button type="submit" className={buttonPrimary}>{t("filings.save")}</button></div>
            </form>
          </Panel>

          {/* Clients on hold. */}
          <Panel title={t("holds.title")} pill={holds.length ? <Pill tone="amber">{holds.length}</Pill> : undefined}>
            {holds.length === 0 ? <Empty>{t("holds.none")}</Empty> : (
              <ul className="mb-4 flex flex-col divide-y divide-hair">
                {holds.map((h) => (
                  <li key={h.org_id ?? h.referrer_id} className="flex items-start gap-3 py-2.5 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{h.name ?? t("someCompany")}
                        {h.referrer_id && <> <Pill tone="ice">{t("holds.referrerPill")}</Pill></>}</p>
                      <p className="text-ink-2">{h.reason}</p>
                      <p className="text-xs text-ink-3">{h.set_by_name ? t("holds.sinceBy", { date: day(h.set_at), name: h.set_by_name }) : t("holds.since", { date: day(h.set_at) })}</p>
                    </div>
                    <form action={liftHoldAction}>
                      {/* A company's hold or a referrer's: the action picks by the field's name. */}
                      <input type="hidden" name={h.referrer_id ? "referrer" : "org"} value={h.referrer_id ?? h.org_id ?? ""} />
                      <button type="submit" className={buttonSecondary}>{t("holds.lift")}</button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
            <form action={setHoldAction} className="mt-3 flex flex-col gap-3">
              <Field label={t("holds.company")}>
                <select name="org" required className={input}>
                  {notHeld.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
              <Field label={t("holds.reason")}>
                <input name="reason" required minLength={5} maxLength={500} className={input} />
              </Field>
              <div><button type="submit" className={buttonPrimary}>{t("holds.set")}</button></div>
            </form>
            {/* A referrer on hold keeps its referral records, payouts and W-9s. */}
            {referrersNotHeld.length > 0 && (
              <form action={setReferrerHoldAction} className="mt-5 flex flex-col gap-3 border-t border-hair pt-4">
                <Field label={t("holds.referrer")}>
                  <select name="referrer" required className={input}>
                    {referrersNotHeld.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </Field>
                <Field label={t("holds.reason")}>
                  <input name="reason" required minLength={5} maxLength={500} className={input} />
                </Field>
                <div><button type="submit" className={buttonPrimary}>{t("holds.setReferrer")}</button></div>
              </form>
            )}
          </Panel>

          {/* Early deletion at a client's request. */}
          <Panel title={t("early.title")}>
            <p className="mb-3 text-xs text-ink-3">{t("early.rule")}</p>
            {closed.length === 0 ? <Empty>{t("early.none")}</Empty> : (
              <form action={requestEarlyAction} className="flex flex-col gap-3">
                <Field label={t("holds.company")}>
                  <select name="org" required className={input}>
                    {closed.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label={t("early.on")}>
                  <DateField name="on" required className={input} />
                </Field>
                <div><button type="submit" className={buttonDanger}>{t("early.submit")}</button></div>
              </form>
            )}
          </Panel>

          <Panel title={t("export.title")} id="export">
            <ExportPanel exports={exports} back="/team/data-retention" companies={companies} />
          </Panel>
        </div>
      </div>
    </>
  );
}
