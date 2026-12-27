// /team/ai/providers: the AI companies the portal may call, and their keys.
// Each card links to the company's own page for API keys. A superadmin
// pastes a key; the server makes one tiny real call to check it, then seals
// it like a vault secret (src/lib/ai/keys.ts). The key is never shown back:
// only its last 4 characters. "Add a provider" adds another company with its
// models and prices. Needs llm.manage.
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { aiAccess, listCompanies, listModels, listProviderKeys } from "@/lib/ai/queries";
import { readAiNotices } from "@/lib/ai/notices";
import { formatPricePerMillion } from "@/lib/ai/cost";
import {
  addCompanyAction, addModelAction, removeCompanyAction, removeProviderKeyAction, saveProviderKeyAction,
} from "@/lib/ai/actions";
import { AiFrame, AiNotAllowed } from "@/components/ai/frame";
import { KeyForm } from "@/components/ai/key-form";
import { AddModel, AddProvider } from "@/components/ai/model-form";
import { Panel, Pill, buttonDanger, buttonSecondary, summaryLink } from "@/components/team/parts";

export default async function ProvidersPage({ searchParams }: PageProps<"/team/ai/providers">) {
  await guardPage("/team/ai/providers");
  const access = await aiAccess();
  if (!access.manage) return <AiNotAllowed />;
  const t = await getTranslations("ai.providers");
  const format = await getFormatter();
  const [companies, keys, models] = await Promise.all([listCompanies(), listProviderKeys(), listModels()]);

  return (
    <AiFrame tab="providers" manage notices={readAiNotices(await searchParams)}>
      <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
        {companies.map((company) => {
          const { provider, name } = company;
          const key = keys.find((k) => k.provider === provider);
          return (
            <Panel key={provider} title={name}
              pill={key ? <Pill tone="blue">{t("connected")}</Pill> : <Pill>{t("noKey")}</Pill>}>
              {/* The company's own page for making and finding keys, in a new tab. */}
              <div className="mb-5">
                <a href={company.keys_url} target="_blank" rel="noopener noreferrer" className={`${buttonSecondary} w-full py-2`}>
                  {t("openKeysPage")}
                  <svg aria-hidden="true" viewBox="0 0 20 20" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M8 5H5v10h10v-3M11 4h5v5M16 4l-7 7" />
                  </svg>
                  <span className="sr-only">{t("newTab")}</span>
                </a>
                <a href={company.keys_url} target="_blank" rel="noopener noreferrer"
                  className="mt-2 block break-all text-xs text-ink-3 hover:text-blue hover:underline">
                  {company.keys_url}
                </a>
              </div>
              {key ? (
                <dl className="mb-4 grid grid-cols-[7rem_1fr] gap-y-1.5 text-sm">
                  <dt className="text-ink-3">{t("key")}</dt>
                  <dd className="font-mono">{t("masked", { last4: key.key_last4 })}</dd>
                  <dt className="text-ink-3">{t("tested")}</dt>
                  <dd>{format.dateTime(new Date(key.tested_at), { dateStyle: "medium", timeStyle: "short" })}</dd>
                  <dt className="text-ink-3">{t("addedBy")}</dt>
                  <dd>{key.added_by_name ?? t("unknown")}</dd>
                </dl>
              ) : (
                <p className="mb-4 text-sm text-ink-2">{t("noKeyHint")}</p>
              )}
              <KeyForm action={saveProviderKeyAction} provider={provider} name={name} hasKey={!!key} />
              {key && (
                <form action={removeProviderKeyAction} className="mt-4 border-t border-hair pt-4">
                  <input type="hidden" name="provider" value={provider} />
                  <button type="submit" className={buttonDanger}>{t("remove")}</button>
                  <p className="mt-2 text-xs text-ink-3">{t("removeNote")}</p>
                </form>
              )}
              {!company.built_in && (
                <div className="mt-4 flex flex-col gap-4 border-t border-hair pt-4">
                  <div>
                    <h3 className="mb-2 text-xs text-ink-3">{t("models")}</h3>
                    <ul className="flex flex-col gap-1.5 text-sm">
                      {models.filter((m) => m.provider === provider).map((m) => (
                        <li key={m.id} className={`flex flex-wrap justify-between gap-x-3 ${m.active ? "" : "text-ink-3 line-through"}`}>
                          <span className="min-w-0 break-words">{m.name}</span>
                          <span className="text-ink-3">
                            {t("prices", { input: formatPricePerMillion(m.input_micro_usd), output: formatPricePerMillion(m.output_micro_usd) })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <AddModel action={addModelAction} provider={provider} />
                  {/* Folded, so the provider can't be removed with one stray click. */}
                  <details>
                    <summary className={summaryLink}>{t("removeProvider")}</summary>
                    <form action={removeCompanyAction} className="mt-3">
                      <input type="hidden" name="provider" value={provider} />
                      <p className="mb-2 text-xs text-ink-3">{t("removeProviderNote")}</p>
                      <button type="submit" className={buttonDanger}>{t("removeProviderYes", { name })}</button>
                    </form>
                  </details>
                </div>
              )}
            </Panel>
          );
        })}
        {/* key: closes and empties the form once a company was added. */}
        <AddProvider key={companies.length} action={addCompanyAction} taken={companies.map((c) => c.provider)} />
      </div>
    </AiFrame>
  );
}
