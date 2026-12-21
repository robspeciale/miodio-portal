// /team/ai/prompts: the Intake Chat's two editable instructions, in plain
// English: the fit rules (how the site chat recommends, its budget question
// and wording rules) and how the session host's brief is written.
// Each save is a new version (older ones stay listed, so a change can be
// copied back) and an audit entry. The exact answer format the portal reads
// is added by the server code and is not editable here.
// Needs llm.manage (superadmins, after two-factor).
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { aiAccess } from "@/lib/ai/queries";
import { listPrompts, PROMPT_KEYS } from "@/lib/intake/queries";
import { savePromptAction, type IntakeNotice } from "@/lib/intake/actions";
import { stamp } from "@/lib/team/format";
import { AiFrame, AiNotAllowed } from "@/components/ai/frame";
import { Empty, Panel, Pill, buttonPrimary, input } from "@/components/team/parts";
import { Toast } from "@/components/ui/toast";

const NOTICES: IntakeNotice[] = ["promptSaved", "notAllowed", "invalid", "generic"];

// The message keys (intake.prompts.<name>) for each instruction's title and hint.
const PROMPT_NAMES: Record<(typeof PROMPT_KEYS)[number], string> = {
  "intake_chat.fit_rules": "fitRules",
  "intake_chat.brief": "brief",
  "assistant.instructions": "assistant",
  "new_work.interview": "newWorkInterview",
  "new_work.quote_draft": "quoteDraft",
  "translation.instructions": "translation",
  "mcc.bot_proposal": "botProposal",
};

export default async function PromptsPage({ searchParams }: PageProps<"/team/ai/prompts">) {
  await guardPage("/team/ai/prompts");
  const access = await aiAccess();
  if (!access.manage) return <AiNotAllowed />;
  const t = await getTranslations("intake.prompts");
  const format = await getFormatter();
  const prompts = await listPrompts();
  const raw = (await searchParams).intake;
  const notice = NOTICES.find((n) => n === raw);

  return (
    <AiFrame tab="prompts" manage>
      {/* Saved: a pop-up. Anything else: a red bar that stays. */}
      {notice === "promptSaved" && <Toast clear={["notice"]}>{t(`notices.${notice}`)}</Toast>}
      {notice && notice !== "promptSaved" && (
        <p role="alert" className="mb-5 rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">
          {t(`notices.${notice}`)}
        </p>
      )}
      <div className="flex flex-col gap-5">
        {PROMPT_KEYS.map((key) => {
          const versions = prompts[key];
          const current = versions[0];
          const name = PROMPT_NAMES[key];
          return (
            <Panel key={key} title={t(`${name}.title`)}
              pill={current ? <Pill tone="blue">{t("version", { version: current.version })}</Pill> : undefined}>
              <p className="mb-3 text-sm text-ink-2">{t(`${name}.hint`)}</p>
              <form action={savePromptAction} className="flex flex-col gap-3">
                <input type="hidden" name="key" value={key} />
                <textarea name="body" required maxLength={100000} rows={18} defaultValue={current?.body ?? ""}
                  aria-label={t(`${name}.title`)} className={`${input} font-mono text-xs leading-relaxed`} />
                <div><button type="submit" className={buttonPrimary}>{t("save")}</button></div>
              </form>
              <details className="mt-4">
                <summary className="cursor-pointer text-sm text-ink-2">{t("history", { count: versions.length })}</summary>
                {versions.length === 0 ? <Empty>{t("none")}</Empty> : (
                  <ul className="mt-3 flex flex-col gap-3">
                    {versions.map((v) => (
                      <li key={v.version}>
                        <p className="font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                          {t("version", { version: v.version })} · {stamp(format, v.createdAt)}
                          {v.authorName ? ` · ${v.authorName}` : ""}
                        </p>
                        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-xl border border-hair bg-surface-2 p-3 text-xs">{v.body}</pre>
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </Panel>
          );
        })}
      </div>
    </AiFrame>
  );
}
