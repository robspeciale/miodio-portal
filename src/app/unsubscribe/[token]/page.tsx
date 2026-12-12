// /unsubscribe/<token>: the link at the bottom of every newsletter.
//
// Works without signing in. Opening the page changes nothing (mail systems
// open links on their own to check them); the person presses one button,
// and the server checks the link's signature and takes them off the list
// (src/lib/newsletter/unsubscribe.ts). The page never shows the email
// address, so a forwarded link reveals nothing.
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AuthShell } from "@/components/auth/auth-shell";
import { primaryButton } from "@/components/auth/form-bits";
import { unsubscribeAction } from "@/lib/newsletter/public-actions";

const RESULTS = ["done", "invalid", "error"] as const;

// Search engines must never list someone's unsubscribe page.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function UnsubscribePage({ params, searchParams }: PageProps<"/unsubscribe/[token]">) {
  const { token } = await params;
  const raw = (await searchParams).result;
  const result = RESULTS.find((r) => r === (Array.isArray(raw) ? raw[0] : raw));
  const t = await getTranslations("newsletter.unsubscribe");

  if (result) {
    return <AuthShell eyebrow={t("eyebrow")} title={t(`${result}.title`)} subtitle={t(`${result}.body`)}>{null}</AuthShell>;
  }
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("body")}>
      <form action={unsubscribeAction}>
        <input type="hidden" name="token" value={token} />
        <button type="submit" className={primaryButton}>{t("button")}</button>
      </form>
    </AuthShell>
  );
}
