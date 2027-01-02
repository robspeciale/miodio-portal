// "Have a referral code?" on the sign-up page. A code someone types in wins
// over a link they clicked (partner terms, section 3). It is its own small
// form, next to the sign-up form and not inside it: it goes to /r, which
// remembers the code in a cookie and comes back here with ?code=saved.
import { getTranslations } from "next-intl/server";
import { inputClass, secondaryButton } from "@/components/auth/form-bits";

export async function ReferralCode({ result }: { result: string | undefined }) {
  const t = await getTranslations("signUp.referral");
  if (result === "saved") return <p role="status" className="mt-5 text-center text-sm text-ice">{t("saved")}</p>;
  return (
    <details className="mt-5 text-sm" open={result === "invalid"}>
      <summary className="min-h-11 cursor-pointer text-center font-medium text-ink-2">{t("title")}</summary>
      <form action="/r" method="get" className="mt-2 flex flex-col gap-3">
        <label className="flex flex-col gap-1.5 font-medium text-ink-2">{t("label")}
          <input name="code" required minLength={3} maxLength={32} pattern="[A-Za-z0-9_\-]{3,32}" autoComplete="off" className={`${inputClass} font-mono`} />
        </label>
        {result === "invalid" && <p role="alert" className="text-amber">{t("invalid")}</p>}
        <p className="text-xs text-ink-3">{t("help")}</p>
        <button type="submit" className={secondaryButton}>{t("submit")}</button>
      </form>
    </details>
  );
}
