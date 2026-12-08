// Team dashboard (placeholder). Opens only for team members whose sign-in
// passed two-factor; src/proxy.ts and guardPage below both check.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { Logo } from "@/components/logo";
import { SignOutButton } from "@/components/auth/sign-out-button";

export default async function TeamPage() {
  await guardPage("/team");
  const t = await getTranslations("auth.team");
  const c = await getTranslations("auth.common");
  return (
    <main className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-10 px-6 py-8">
      <header className="flex items-center justify-between">
        <Logo />
        <div className="flex items-center gap-4">
          <Link href="/account/security" className="text-sm text-ink-2 hover:text-ink">{c("accountSecurity")}</Link>
          <SignOutButton />
        </div>
      </header>
      <section>
        <p className="font-mono text-xs uppercase tracking-widest text-ice">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="mt-2 text-ink-2">{t("body")}</p>
      </section>
    </main>
  );
}
