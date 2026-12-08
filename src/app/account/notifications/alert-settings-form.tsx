"use client";
// The alert settings form: a switch per kind of event and channel, email
// timing (instant or daily digest), and quiet hours for texts.
// The switches are ordinary checkboxes styled as switches, so the form also
// works with a keyboard and screen readers.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { saveAlertSettings, type AlertSettingsState } from "@/lib/notifications/actions";
import type { MyAlertSettings } from "@/lib/notifications/queries";
import { CHANNELS, KINDS, LOCKED_ON, type Channel } from "@/lib/notifications/routing";
import { ErrorNote, Notice, inputClass, primaryButton } from "@/components/auth/form-bits";
import { LockIcon } from "./lock-icon";

// A checkbox drawn as an on/off switch (blue when on).
const switchClass =
  "relative h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full border border-hair bg-surface-2 transition-colors " +
  "checked:border-blue checked:bg-blue focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue " +
  "before:absolute before:left-0.5 before:top-0.5 before:size-3.5 before:rounded-full before:bg-ink-3 before:transition-transform " +
  "checked:before:translate-x-4 checked:before:bg-white";

// The grid used by the header row and every kind's row: a label, then 4 columns.
// Narrower columns on phones, so the event names keep room.
const row = "grid grid-cols-[minmax(0,1fr)_repeat(4,2.25rem)] items-center gap-x-1 sm:grid-cols-[minmax(0,1fr)_repeat(4,3.5rem)] sm:gap-x-2";

export function AlertSettingsForm({ settings, hours }: { settings: MyAlertSettings; hours: { value: number; label: string }[] }) {
  const t = useTranslations("notifications.settings");
  const k = useTranslations("notifications.kinds");
  const c = useTranslations("auth.common");
  const [state, action, pending] = useActionState(saveAlertSettings, {} as AlertSettingsState);
  const channel = (ch: Channel) => t(`channels.${ch}`);

  return (
    <form action={action} className="flex flex-col gap-6">
      {state.saved && <Notice>{t("saved")}</Notice>}
      {state.error && <ErrorNote>{t(state.error)}</ErrorNote>}

      {/* The table of kinds and channels */}
      <div role="group" aria-label={t("title")} className="flex flex-col">
        <div className={`${row} border-b border-hair pb-2 font-mono text-[0.65rem] uppercase tracking-widest text-ink-3`}>
          <span>{t("event")}</span>
          {CHANNELS.map((ch) => <span key={ch} className="text-center">{channel(ch)}</span>)}
        </div>
        {KINDS.map((kind) => (
          <div key={kind} className={`${row} border-b border-hair py-3`}>
            <span className="text-sm">
              {k(kind)}
              {kind === LOCKED_ON && <span className="ml-2 text-ink-3">{t("alwaysOn")}</span>}
            </span>
            {CHANNELS.map((ch) => {
              const label = t("toggleLabel", { kind: k(kind), channel: channel(ch) });
              if (kind === LOCKED_ON) {
                // Security: in the portal and by email, always; no text or push.
                return (
                  <span key={ch} className="flex justify-center text-ink-3">
                    {ch === "in_app" || ch === "email"
                      ? <LockIcon label={`${label}: ${t("lockedLabel")}`} />
                      : <span aria-label={`${label}: ${t("notOffered")}`}>-</span>}
                  </span>
                );
              }
              return (
                <span key={ch} className="flex justify-center">
                  <input type="checkbox" name={`${kind}.${ch}`} aria-label={label}
                    defaultChecked={settings.prefs[kind][ch]} className={switchClass} />
                </span>
              );
            })}
          </div>
        ))}
      </div>

      {/* Email timing */}
      <fieldset className="flex flex-col gap-3">
        <legend className="font-display font-semibold">{t("timingTitle")}</legend>
        <p className="text-sm text-ink-3">{t("timingNote")}</p>
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-xl border border-hair bg-surface-2 p-1 text-sm">
            {(["instant", "digest"] as const).map((value) => (
              <label key={value}
                className="cursor-pointer rounded-lg px-3 py-1.5 text-ink-2 has-checked:bg-surface has-checked:text-ink has-focus-visible:outline-2 has-focus-visible:outline-blue">
                <input type="radio" name="timing" value={value} defaultChecked={settings.digest === (value === "digest")}
                  className="sr-only" />
                {t(value)}
              </label>
            ))}
          </div>
          <label className="flex items-center gap-2 whitespace-nowrap text-sm text-ink-2">
            {t("digestHour")}
            <select name="digest_hour" defaultValue={settings.digestHour} className={`${inputClass} w-auto py-2`}>
              {hours.map((h) => <option key={h.value} value={h.value}>{h.label}</option>)}
            </select>
          </label>
        </div>
      </fieldset>

      {/* Quiet hours for texts */}
      <fieldset className="flex flex-col gap-3">
        <legend className="font-display font-semibold">{t("quietTitle")}</legend>
        <p className="text-sm text-ink-3">{t("quietNote")}</p>
        <div className="flex flex-wrap items-center gap-3 text-sm text-ink-2">
          <label className="flex items-center gap-2">
            {t("quietFrom")}
            <input type="time" name="quiet_start" required defaultValue={settings.quietStart} className={`${inputClass} w-auto py-2`} />
          </label>
          <label className="flex items-center gap-2">
            {t("quietTo")}
            <input type="time" name="quiet_end" required defaultValue={settings.quietEnd} className={`${inputClass} w-auto py-2`} />
          </label>
        </div>
      </fieldset>

      <p className="text-xs text-ink-3">{t("timeZone", { zone: settings.timeZone.replaceAll("_", " ") })} {t("comingSoon")}</p>

      <button type="submit" disabled={pending} className={primaryButton}>
        {pending ? c("working") : t("save")}
      </button>
    </form>
  );
}
