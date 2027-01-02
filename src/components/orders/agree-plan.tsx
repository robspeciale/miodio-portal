"use client";
// The form of the care plan page. Nothing is ticked or picked for them,
// unless they already have a saved way to pay (then it is the only one).
// Other words (another way to pay) are another box, so they tick it again.
import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { agreeToPlan } from "@/lib/care-plans/actions";
import { BANK_NOTICE, SPANISH_NOTICE } from "@/lib/legal/words";
import { Box, field, outline, primary } from "./ui";

type Way = { method: "bank" | "card"; disclosure: string; boxes: string[]; button: string };
type Start = { name: string; title: string; company: string; entity: string; address: string };

export function AgreePlan({ planKey, id, ways, start, spanish }: { planKey: string; id: string; ways: Way[]; start: Start; spanish: boolean }) {
  const t = useTranslations("carePlan");
  const router = useRouter();
  const [who, setWho] = useState(start);
  const [method, setMethod] = useState<Way["method"] | null>(ways.length === 1 ? ways[0].method : null);
  const [ticked, setTicked] = useState<Record<string, string>>({});
  const [note, setNote] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [busy, run] = useTransition();
  const way = ways.find((w) => w.method === method);

  const agree = () => run(async () => {
    setNote(null);
    const r = await agreeToPlan(planKey, {
      id, method: method ?? "", name: who.name, title: who.title, company: who.company, entity: who.entity, businessAddress: who.address,
      disclosure: way?.disclosure ?? "", boxes: (way?.boxes ?? []).map((text) => ({ text, at: ticked[text] ?? "" })),
    }).catch(() => ({ status: "failed" as const }));
    if (r.status === "done") { setLeaving(true); window.location.assign(r.path); return; }
    if (r.status === "changed") { setTicked({}); router.refresh(); }
    setNote(r.status);
  });

  const line = (key: keyof Start, name: string, fill: string, max: number, min = 1, placeholder?: string) => (
    <label className="flex flex-col gap-1.5 text-sm"><span className="text-ink-2">{t(`form.${key}`)}</span>
      <input name={name} required minLength={min} maxLength={max} autoComplete={fill} placeholder={placeholder}
        value={who[key]} onChange={(e) => setWho({ ...who, [key]: e.target.value })} className={field} /></label>
  );

  return (
    <form method="post" action={`/billing/plans/${planKey}/documents`} target="_blank" className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); agree(); }}>
      <input type="hidden" name="id" value={id} />
      <Box title={t("form.who")}>
        <p className="mb-4 text-sm text-ink-2">{t("form.whoHint")}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {line("name", "name", "name", 100)}
          {line("title", "title", "organization-title", 100)}
          {line("company", "company", "organization", 200)}
          {line("entity", "entity", "off", 100, 2, t("form.entityPlaceholder"))}
          <div className="sm:col-span-2">{line("address", "businessAddress", "street-address", 300, 5)}</div>
        </div>
      </Box>
      <Box title={t("form.how")}>
        <div className="flex flex-col gap-3">
          {ways.map((w) => (
            <label key={w.method} className="flex gap-3 rounded-2xl border border-hair p-4">
              <input type="radio" name="method" value={w.method} required checked={method === w.method} onChange={() => setMethod(w.method)} className="mt-1 size-4 shrink-0 accent-blue" />
              <span><span className="block font-medium">{t(`form.${w.method}`)}</span>
                {w.method === "bank" && <span className="mt-1 block text-sm text-ink-2">{BANK_NOTICE}</span>}</span>
            </label>
          ))}
        </div>
        {ways.length === 1 && <p className="mt-3 text-sm text-ink-3">{t("form.saved")}</p>}
      </Box>
      {way && (
        <Box title={t("form.agree")}>
          <p className="font-bold" data-testid="plan-disclosure">{way.disclosure}</p>
          {spanish && <p lang="es" className="mt-5 rounded-2xl border border-amber/30 bg-amber/10 p-4">{SPANISH_NOTICE}</p>}
          <p className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
            {/* Posts what is filled in to the documents page, in a new tab. It starts nothing. */}
            <button type="button" className={outline} onClick={(e) => {
              const form = e.currentTarget.form!;
              const inputs = [...form.querySelectorAll<HTMLInputElement>("input:not([type=checkbox])")];
              if (inputs.every((i) => i.reportValidity())) form.submit();
            }}>{t("form.documents")}</button>
            <Link href="/terms" target="_blank" className="text-sm text-blue hover:underline">{t("form.terms")}</Link>
            <a href="/terms/pdf" target="_blank" className="text-sm text-blue hover:underline">{t("form.termsPdf")}</a>
          </p>
          <div className="mt-6 flex flex-col gap-4" data-testid="plan-boxes">
            {way.boxes.map((text) => (
              <label key={text} className="flex gap-3">
                <input type="checkbox" required checked={Boolean(ticked[text])} className="mt-1 size-5 shrink-0 accent-blue"
                  onChange={(e) => setTicked({ ...ticked, [text]: e.target.checked ? new Date().toISOString() : "" })} />
                <span>{text}</span>
              </label>
            ))}
          </div>
          <p className="mt-6"><button type="submit" disabled={busy || leaving} className={primary}>{busy || leaving ? t("form.working") : way.button}</button></p>
        </Box>
      )}
      {note && <p role="alert" className="text-red">{t(`errors.${note}` as "errors.failed")}</p>}
    </form>
  );
}
