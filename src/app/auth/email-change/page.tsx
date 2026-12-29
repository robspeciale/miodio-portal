// Where both links of an email change lead (supabase/templates/email-change.html).
// Public: people often open them on another device. Nothing happens until the
// button is pressed, because some mail programs open every link by themselves
// to check it, and that must not approve the change.
import { getTranslations } from "next-intl/server";
import { AuthShell } from "@/components/auth/auth-shell";
import { EmailChangeForm } from "./email-change-form";

export default async function EmailChangePage({ searchParams }: PageProps<"/auth/email-change">) {
  const token = (await searchParams).token_hash;
  const t = await getTranslations("auth.emailChange");
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")}>
      <EmailChangeForm token={typeof token === "string" ? token : ""} />
    </AuthShell>
  );
}
