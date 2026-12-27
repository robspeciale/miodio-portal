"use client";
// Two forms on /team/ai/providers that take a model and its prices:
//   AddProvider  the "Add a provider" tile: pick a well-known company or
//                "Custom", then its first model
//   AddModel     one more model for a company that was added
//
// Both send the form themselves instead of letting the browser do it, so
// everything typed is still there when the server finds a mistake. On
// success the server goes to the page with a "saved" message.
import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { COMPANY_PRESETS } from "@/lib/ai/companies";
import type { AiErrorKey } from "@/lib/ai/notices";
import { button, input, link, secondary } from "./form-styles";

type Action = (form: FormData) => Promise<{ error: AiErrorKey } | undefined>;

// Sends a form to a server action and keeps the problem it answers with.
function useSend(action: Action, after?: () => void) {
  const [error, setError] = useState<AiErrorKey | null>(null);
  const [sending, start] = useTransition();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    start(async () => {
      // No answer means it worked: the server is already opening the page.
      const answer = await action(form);
      start(() => (answer?.error ? setError(answer.error) : after?.()));
    });
  };
  return { error, setError, sending, submit };
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-ink-3">{label}</span>
      {children}
      {hint && <span className="text-xs text-ink-3">{hint}</span>}
    </label>
  );
}

function Problem({ error }: { error: AiErrorKey | null }) {
  const t = useTranslations("ai.notices.error");
  return error && (
    <p role="alert" className="rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-sm text-red">{t(error)}</p>
  );
}

// The model's id, name and three prices (dollars per million tokens).
function ModelFields({ example }: { example: string }) {
  const t = useTranslations("ai.providers.model");
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("id")} hint={t("idHint")}>
          <input name="modelId" required maxLength={120} pattern="[A-Za-z0-9@~][A-Za-z0-9@~._:\/\-]+" title={t("idHint")}
            autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={t("example", { example })} className={`${input} font-mono`} />
        </Field>
        <Field label={t("name")} hint={t("nameHint")}>
          <input name="modelName" maxLength={80} autoComplete="off" className={input} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t("input")}><input name="input" required inputMode="decimal" placeholder="0.00" autoComplete="off" className={input} /></Field>
        <Field label={t("output")}><input name="output" required inputMode="decimal" placeholder="0.00" autoComplete="off" className={input} /></Field>
        <Field label={t("cached")}><input name="cached" inputMode="decimal" placeholder={t("optional")} autoComplete="off" className={input} /></Field>
      </div>
      <p className="text-xs text-ink-3">{t("pricesNote")}</p>
    </>
  );
}

// taken: the ids of the companies already on the page.
export function AddProvider({ action, taken }: { action: Action; taken: string[] }) {
  const t = useTranslations("ai.providers");
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const { error, setError, sending, submit } = useSend(action);
  const preset = COMPANY_PRESETS.find((p) => p.slug === choice);
  const pick = (slug: string) => { setChoice(slug); setError(null); };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}
        className="flex min-h-44 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-hair p-5 text-center transition-colors hover:border-blue/60 hover:bg-blue/5">
        <span aria-hidden="true" className="flex size-11 items-center justify-center rounded-full bg-blue/10 text-blue">
          <svg viewBox="0 0 20 20" className="size-5"><path d="M10 4v12M4 10h12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
        </span>
        <span className="font-display font-semibold">{t("addProvider")}</span>
        <span className="max-w-64 text-sm text-ink-2">{t("addProviderHint")}</span>
      </button>
    );
  }

  return (
    <section className="rounded-2xl border border-blue/40 bg-surface p-5 lg:col-span-full">
      <h2 className="font-display text-base font-semibold tracking-tight">{t("addProvider")}</h2>
      <div role="group" aria-label={t("pickProvider")} className="mt-4 flex flex-wrap gap-2">
        {[...COMPANY_PRESETS.map((p) => ({ slug: p.slug, name: p.name })), { slug: "custom", name: t("custom") }].map((p) => {
          const there = taken.includes(p.slug);
          return (
            <button key={p.slug} type="button" aria-pressed={choice === p.slug} disabled={there} onClick={() => pick(p.slug)}
              className={`rounded-full border px-3.5 py-1.5 text-sm disabled:opacity-45 ${
                choice === p.slug ? "border-blue bg-blue/10 text-blue" : "border-hair text-ink-2 hover:border-ink-3 hover:text-ink"}`}>
              {there ? t("alreadyThere", { name: p.name }) : p.name}
            </button>
          );
        })}
      </div>
      {!choice && (
        <>
          <p className="mt-4 text-sm text-ink-2">{t("pickHint")}</p>
          <button type="button" onClick={() => setOpen(false)} className={`${secondary} mt-4`}>{t("cancel")}</button>
        </>
      )}
      {choice && (
        // key: choosing another company starts with an empty form.
        <form key={choice} onSubmit={submit} className="mt-5 flex flex-col gap-4">
          <input type="hidden" name="preset" value={choice} />
          {preset ? (
            <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[9rem_1fr]">
              <dt className="text-ink-3">{t("baseUrl")}</dt>
              <dd className="break-all font-mono text-xs leading-5">{preset.baseUrl}</dd>
              <dt className="text-ink-3">{t("keysUrl")}</dt>
              <dd className="break-all font-mono text-xs leading-5">{preset.keysUrl}</dd>
            </dl>
          ) : (
            <>
              <p className="text-sm text-ink-2">{t("customNote")}</p>
              <div className="grid gap-3 lg:grid-cols-3">
                <Field label={t("companyName")}><input name="name" required maxLength={60} autoComplete="off" className={input} /></Field>
                <Field label={t("baseUrl")} hint={t("baseUrlHint")}>
                  <input name="baseUrl" type="url" required maxLength={300} placeholder="https://api.example.com/v1" autoComplete="off" className={input} />
                </Field>
                <Field label={t("keysUrl")} hint={t("keysUrlHint")}>
                  <input name="keysUrl" type="url" required maxLength={300} placeholder="https://" autoComplete="off" className={input} />
                </Field>
              </div>
            </>
          )}
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-hair pt-4">
            <h3 className="text-sm font-medium">{t("firstModel")}</h3>
            {preset && (
              <a href={preset.pricesUrl} target="_blank" rel="noopener noreferrer" className={link}>
                {t("seePrices", { name: preset.name })}
              </a>
            )}
          </div>
          <ModelFields example={preset?.modelExample ?? "acme-large-2"} />
          <Problem error={error} />
          <div className="flex gap-2">
            <button type="submit" disabled={sending} className={button}>{t("addThis")}</button>
            <button type="button" onClick={() => { setOpen(false); setChoice(null); setError(null); }} className={secondary}>{t("cancel")}</button>
          </div>
        </form>
      )}
    </section>
  );
}

export function AddModel({ action, provider }: { action: Action; provider: string }) {
  const t = useTranslations("ai.providers");
  const [open, setOpen] = useState(false);
  const { error, setError, sending, submit } = useSend(action, () => setOpen(false));
  return (
    <div>
      <button type="button" aria-expanded={open} className={link} onClick={() => { setOpen(!open); setError(null); }}>{t("addModel")}</button>
      {open && (
        <form onSubmit={submit} className="mt-3 flex flex-col gap-3">
          <input type="hidden" name="provider" value={provider} />
          <ModelFields example={COMPANY_PRESETS.find((p) => p.slug === provider)?.modelExample ?? "acme-large-2"} />
          <Problem error={error} />
          <div><button type="submit" disabled={sending} className={button}>{t("addThisModel")}</button></div>
        </form>
      )}
    </div>
  );
}
