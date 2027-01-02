// The Verify page (/verify): anyone holding a copy of a signed MioDio
// agreement can check that it is exactly the file MioDio sealed. Public,
// like the proposal link. The file is hashed in the browser; only its
// SHA-256 is sent (src/lib/agreements/verify-actions.ts).
import { getTranslations } from "next-intl/server";
import { Logo } from "@/components/logo";
import { LegalLinks } from "@/components/legal/legal-links";
import { VerifyForm } from "./verify-form";

export default async function VerifyPage() {
  const t = await getTranslations("verify");
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col gap-6 px-6 py-10">
      <header><Logo /></header>
      <h1 className="font-display text-2xl font-semibold">{t("title")}</h1>
      <p className="text-ink-2">{t("intro")}</p>
      <VerifyForm />
      <footer className="mt-auto"><LegalLinks /></footer>
    </main>
  );
}
