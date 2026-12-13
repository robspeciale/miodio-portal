// Pieces shared by Team > Content > Toolkit, Newsletter, Help and Translations: the tabs
// at the top, and the "saved" / "something is wrong" message bar.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { ErrorKey, OkKey } from "@/lib/toolkit/notices";
import { Toast } from "@/components/ui/toast";

export async function ContentTabs({ open }: { open: "toolkit" | "newsletter" | "help" | "translations" }) {
  const t = await getTranslations("toolkit.content.tabs");
  // The Translations tab's name lives with the rest of its words (translation.*).
  const tr = await getTranslations("translation.team");
  return (
    <nav className="mb-5 flex gap-2" aria-label={t("toolkit")}>
      {(["toolkit", "newsletter", "help", "translations"] as const).map((tab) => (
        <Link key={tab} href={`/team/content/${tab}`} aria-current={tab === open ? "page" : undefined}
          className={`rounded-lg border px-3 py-1.5 text-sm ${tab === open ? "border-blue/40 bg-blue/10 text-ink" : "border-hair text-ink-2 hover:border-ink-3"}`}>
          {tab === "translations" ? tr("tab") : t(tab)}
        </Link>
      ))}
    </nav>
  );
}

export async function ContentNotices({ ok, error }: { ok?: OkKey; error?: ErrorKey }) {
  if (!ok && !error) return null;
  const t = await getTranslations("toolkit.notices");
  // The ok message floats as a pop-up, so only an error needs room here.
  return (
    <div className={error ? "mb-5 flex flex-col gap-2" : undefined}>
      {ok && <Toast>{t(`ok.${ok}`)}</Toast>}
      {error && <p role="alert" className="rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(`error.${error}`)}</p>}
    </div>
  );
}
