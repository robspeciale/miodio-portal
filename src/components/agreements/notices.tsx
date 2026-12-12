// The message after a change on the quote and template screens: blue for
// done, red for a problem. Keys come from the page address
// (src/lib/agreements/notices.ts); words from agreements.notices.
import { getTranslations } from "next-intl/server";
import type { ErrorKey, OkKey } from "@/lib/agreements/notices";

export async function AgreementNotices({ ok, error }: { ok?: OkKey; error?: ErrorKey }) {
  if (!ok && !error) return null;
  const t = await getTranslations("agreements.notices");
  return (
    <div className="mb-5 flex flex-col gap-2">
      {ok && <p role="status" className="rounded-xl border border-blue/40 bg-blue/10 px-4 py-2.5 text-sm">{t(`ok.${ok}`)}</p>}
      {error && <p role="alert" className="rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(`error.${error}`)}</p>}
    </div>
  );
}
