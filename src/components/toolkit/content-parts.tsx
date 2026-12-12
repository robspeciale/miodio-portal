// Pieces shared by Team > Content > Toolkit, Newsletter and Help: the three tabs
// at the top, and the "saved" / "something is wrong" message bar.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { ErrorKey, OkKey } from "@/lib/toolkit/notices";

export async function ContentTabs({ open }: { open: "toolkit" | "newsletter" | "help" }) {
  const t = await getTranslations("toolkit.content.tabs");
  return (
    <nav className="mb-5 flex gap-2" aria-label={t("toolkit")}>
      {(["toolkit", "newsletter", "help"] as const).map((tab) => (
        <Link key={tab} href={`/team/content/${tab}`} aria-current={tab === open ? "page" : undefined}
          className={`rounded-lg border px-3 py-1.5 text-sm ${tab === open ? "border-blue/40 bg-blue/10 text-ink" : "border-hair text-ink-2 hover:border-ink-3"}`}>
          {t(tab)}
        </Link>
      ))}
    </nav>
  );
}

export async function ContentNotices({ ok, error }: { ok?: OkKey; error?: ErrorKey }) {
  if (!ok && !error) return null;
  const t = await getTranslations("toolkit.notices");
  return (
    <div className="mb-5 flex flex-col gap-2">
      {ok && <p role="status" className="rounded-xl border border-blue/40 bg-blue/10 px-4 py-2.5 text-sm">{t(`ok.${ok}`)}</p>}
      {error && <p role="alert" className="rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(`error.${error}`)}</p>}
    </div>
  );
}
