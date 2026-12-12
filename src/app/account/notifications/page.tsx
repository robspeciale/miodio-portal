// Settings > Alerts: each person chooses how they hear about each kind of
// event (in the portal, by email, text or push), whether emails come right
// away or in one daily digest, and quiet hours for texts.
// Matches the "Alerts" card of mockup 12-settings.png. Below it, the "Phone
// app" control turns push alerts on for this device (mockup 13-phone-app.png).
// Client Owners also set the company's hourly rate for the monthly value
// report here (src/components/reports/hourly-rate-panel.tsx).
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { homeFor } from "@/lib/auth/route-for";
import { getMyAlertSettings } from "@/lib/notifications/queries";
import { AuthShell } from "@/components/auth/auth-shell";
import { Notice } from "@/components/auth/form-bits";
import { PhoneAlerts } from "@/components/pwa/phone-alerts";
import { HourlyRatePanel } from "@/components/reports/hourly-rate-panel";
import { AlertSettingsForm } from "./alert-settings-form";

export default async function NotificationSettingsPage({ searchParams }: PageProps<"/account/notifications">) {
  const { claims, state } = await guardPage("/account/notifications");
  const rate = (await searchParams).rate;
  const t = await getTranslations("notifications.settings");
  const c = await getTranslations("auth.common");
  const format = await getFormatter();
  const settings = await getMyAlertSettings(String(claims?.sub ?? ""));

  // "8:00 AM" style labels for the 24 digest hours.
  const hours = Array.from({ length: 24 }, (_, h) => ({
    value: h,
    label: format.dateTime(new Date(Date.UTC(2026, 0, 1, h)), { hour: "numeric", minute: "2-digit", timeZone: "UTC" }),
  }));

  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")} wide>
      <div className="flex flex-col gap-6">
        {settings.loadFailed && <Notice>{t("loadFailed")}</Notice>}
        <AlertSettingsForm settings={settings} hours={hours} />
        {/* Reminds people to pick the Push switches if none is on yet. */}
        <PhoneAlerts anyPushOn={Object.values(settings.prefs).some((p) => p.push)} />
        {/* The company's hourly rate for the monthly value report (client Owners only). */}
        {!state.viewingAs && !state.staffRole && <HourlyRatePanel result={Array.isArray(rate) ? rate[0] : rate} />}
        <Link href={homeFor(state)} className="text-sm text-ice hover:underline">{c("backHome")}</Link>
      </div>
    </AuthShell>
  );
}
