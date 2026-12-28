// Settings > Alerts: each person chooses how they hear about each kind of
// event (in the portal, by email, text or push), whether emails come right
// away or in one daily digest, and quiet hours for texts.
// Matches the "Alerts" card of mockup 12-settings.png. Below it, the "Phone
// app" control turns push alerts on for this device (mockup 13-phone-app.png).
// (The company's hourly rate for the value report moved to /results.)
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { homeFor } from "@/lib/auth/route-for";
import { getMyAlertSettings } from "@/lib/notifications/queries";
import { AccountFrame, inTeamPortal } from "@/components/account/account-frame";
import { Notice } from "@/components/auth/form-bits";
import { PhoneAlerts } from "@/components/pwa/phone-alerts";
import { AlertSettingsForm } from "./alert-settings-form";

export default async function NotificationSettingsPage() {
  const { claims, state } = await guardPage("/account/notifications");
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
    <AccountFrame eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")}>
      <div className="flex flex-col gap-6">
        {settings.loadFailed && <Notice>{t("loadFailed")}</Notice>}
        <AlertSettingsForm settings={settings} hours={hours} />
        {/* Reminds people to pick the Push switches if none is on yet. */}
        <PhoneAlerts anyPushOn={Object.values(settings.prefs).some((p) => p.push)} />
        {!(await inTeamPortal()) && <Link href={homeFor(state)} className="text-sm text-ice hover:underline">{c("backHome")}</Link>}
      </div>
    </AccountFrame>
  );
}
