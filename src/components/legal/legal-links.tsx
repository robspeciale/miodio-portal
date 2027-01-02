// The Terms and Privacy links at the bottom of every page. "className" lets a
// page place them (centered by default).
import { useTranslations } from "next-intl";
import { PRIVACY_URL, TERMS_URL } from "@/lib/terms/links";

export function LegalLinks({ className = "" }: { className?: string }) {
  const t = useTranslations("terms");
  const link = "underline-offset-2 hover:text-ink hover:underline";
  return (
    <nav aria-label={t("linksLabel")} className={`flex justify-center gap-5 text-xs text-ink-3 ${className}`}>
      <a href={TERMS_URL} className={link}>{t("termsLink")}</a>
      <a href={PRIVACY_URL} className={link}>{t("privacyLink")}</a>
    </nav>
  );
}
