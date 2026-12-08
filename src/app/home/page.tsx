// Client home (placeholder). Greets the person by email: the company name
// comes from the database, which arrives with the client dashboard.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { Logo } from "@/components/logo";
import { SignOutButton } from "@/components/auth/sign-out-button";

export default async function HomePage() {
  const { email } = await guardPage("/home");
  const t = await getTranslations("auth.home");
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
        <h1 className="mt-2 break-words font-display text-3xl font-semibold tracking-tight">{t("title", { email })}</h1>
        <p className="mt-2 text-ink-2">{t("body")}</p>
      </section>
    </main>
  );
}
