// The message bar on the pipeline pages after a change: blue for done, red
// for a problem. The keys come from the page address and are checked against
// the lists in src/lib/pipeline/notices.ts; the words are in
// messages/en.json under pipeline.notices.
import { getTranslations } from "next-intl/server";
import type { PipelineError, PipelineOk } from "@/lib/pipeline/notices";
import { Toast } from "@/components/ui/toast";

export async function PipelineNotices({ ok, error }: { ok?: PipelineOk; error?: PipelineError }) {
  if (!ok && !error) return null;
  const t = await getTranslations("pipeline.notices");
  // The ok message floats as a pop-up, so only an error needs room here.
  return (
    <div className={error ? "mb-5 flex flex-col gap-2" : undefined}>
      {ok && <Toast>{t(`ok.${ok}`)}</Toast>}
      {error && <p role="alert" className="rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(`error.${error}`)}</p>}
    </div>
  );
}
