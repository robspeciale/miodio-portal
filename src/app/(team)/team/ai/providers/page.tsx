// /team/ai/providers: the AI companies the portal may call, and their keys.
// A superadmin pastes a key; the server makes one tiny real call to check
// it, then seals it like a vault secret (src/lib/ai/keys.ts). The key is
// never shown back: only its last 4 characters. Needs llm.manage.
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { aiAccess, listProviderKeys } from "@/lib/ai/queries";
import { readAiNotices } from "@/lib/ai/notices";
import { AI_PROVIDERS } from "@/lib/ai/jobs";
import { removeProviderKeyAction, saveProviderKeyAction } from "@/lib/ai/actions";
import { AiFrame, AiNotAllowed } from "@/components/ai/frame";
import { Panel, Pill, buttonDanger, buttonPrimary, input, summaryLink } from "@/components/team/parts";

export default async function ProvidersPage({ searchParams }: PageProps<"/team/ai/providers">) {
  await guardPage("/team/ai/providers");
  const access = await aiAccess();
  if (!access.manage) return <AiNotAllowed />;
  const t = await getTranslations("ai.providers");
  const format = await getFormatter();
  const keys = await listProviderKeys();

  return (
    <AiFrame tab="providers" manage notices={readAiNotices(await searchParams)}>
      <div className="grid gap-5 lg:grid-cols-3">
        {AI_PROVIDERS.map((provider) => {
          const key = keys.find((k) => k.provider === provider);
          return (
            <Panel key={provider} title={t(`names.${provider}`)}
              pill={key ? <Pill tone="blue">{t("connected")}</Pill> : <Pill>{t("noKey")}</Pill>}>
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
              <details className="group">
                <summary className={summaryLink}>{key ? t("replace") : t("add")}</summary>
                <form action={saveProviderKeyAction} className="mt-3 flex flex-col gap-2">
                  <input type="hidden" name="provider" value={provider} />
                  <label className="flex flex-col gap-1">
                    <span className="text-xs text-ink-3">{t("pasteKey")}</span>
                    {/* A password field, so the key is not shown on screen or kept by the browser. */}
                    <input type="password" name="key" required minLength={8} maxLength={500}
                      autoComplete="off" spellCheck={false} className={input} />
                  </label>
                  <p className="text-xs text-ink-3">{t("testNote")}</p>
                  <div><button type="submit" className={buttonPrimary}>{t("testAndSave")}</button></div>
                </form>
              </details>
              {key && (
                <form action={removeProviderKeyAction} className="mt-4 border-t border-hair pt-4">
                  <input type="hidden" name="provider" value={provider} />
                  <button type="submit" className={buttonDanger}>{t("remove")}</button>
                  <p className="mt-2 text-xs text-ink-3">{t("removeNote")}</p>
                </form>
              )}
            </Panel>
          );
        })}
      </div>
    </AiFrame>
  );
}
