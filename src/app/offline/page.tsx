// The "you are offline" page. The service worker (public/sw.js) saves a copy
// of it when the app is installed and shows it when a page cannot load
// because there is no connection. It holds no personal data, so it is safe
// to keep on the device, and anyone may open it (signed in or not).
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { AuthShell } from "@/components/auth/auth-shell";
import { primaryButton } from "@/components/auth/form-bits";

export default async function OfflinePage() {
  const t = await getTranslations("pwa.offline");
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("body")}>
      {/* A plain link, so it works even when the page's scripts could not load. */}
      <Link href="/home" className={primaryButton}>{t("retry")}</Link>
    </AuthShell>
  );
}
