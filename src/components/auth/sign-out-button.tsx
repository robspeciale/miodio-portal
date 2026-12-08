// "Sign out" button. Works without JavaScript: it is a plain form that runs
// the signOut server action, which ends the session and returns to sign-in.
import { getTranslations } from "next-intl/server";
import { signOut } from "@/lib/auth/actions";

export async function SignOutButton({ subtle }: { subtle?: boolean }) {
  const t = await getTranslations("auth.common");
  return (
    <form action={signOut}>
      <button type="submit"
        className={subtle
          ? "text-sm text-ink-3 hover:text-ink"
          : "rounded-xl border border-hair bg-surface-2 px-4 py-2 text-sm font-medium hover:border-ink-3"}>
        {t("signOut")}
      </button>
    </form>
  );
}
