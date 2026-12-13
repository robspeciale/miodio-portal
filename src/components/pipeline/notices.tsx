// The message bar on the pipeline pages after a change: blue for done, red
// for a problem. The keys come from the page address and are checked against
// the lists in src/lib/pipeline/notices.ts; the words are in
// messages/en.json under pipeline.notices.
import { getTranslations } from "next-intl/server";
import type { PipelineError, PipelineOk } from "@/lib/pipeline/notices";

export async function PipelineNotices({ ok, error }: { ok?: PipelineOk; error?: PipelineError }) {
  if (!ok && !error) return null;
  const t = await getTranslations("pipeline.notices");
  return (
    <div className="mb-5 flex flex-col gap-2">
      {ok && <p role="status" className="rounded-xl border border-blue/40 bg-blue/10 px-4 py-2.5 text-sm">{t(`ok.${ok}`)}</p>}
      {error && <p role="alert" className="rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(`error.${error}`)}</p>}
    </div>
  );
}
