// The team's work on referral codes (Affiliates > Program, affiliates.manage):
//   * codes people chose that look like a name or a brand: approve or deny
//   * "never reuse this code" requests: approve (for good) or deny
//   * codes dropped more than 90 days ago: release a general word, or keep it
//     blocked. When in doubt a code stays blocked.
//   * codes chosen lately, and a form to take any code away or change it
import { getFormatter, getTranslations } from "next-intl/server";
import { listChosenCodes, listCodeRequests, listDroppedCodes } from "@/lib/referrals/program-queries";
import { answerRequestAction, decideCodeAction, removeCodeAction, reviewCodeAction } from "@/lib/referrals/program-actions";
import { Panel, inputClass } from "@/components/billing/parts";
import { ReferralForm } from "./action-form";

export async function TeamCodes() {
  const [t, tk, format, chosen, requests, dropped] = await Promise.all([
    getTranslations("referrals.program"), getTranslations("referrals.keep"), getFormatter(),
    listChosenCodes(), listCodeRequests(), listDroppedCodes(),
  ]);
  const date = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", year: "numeric" });

  return (
    <>
      {chosen.waiting.length > 0 && (
        <Panel title={t("chosen.title")}>
          <p className="mb-4 text-sm text-ink-2">{t("chosen.help")}</p>
          <ul className="divide-y divide-hair" data-testid="chosen-codes">
            {chosen.waiting.map((c) => (
              <li key={c.id} className="flex flex-col gap-4 py-4 text-sm">
                <div>
                  <span className="block font-mono font-medium">{c.code}</span>
                  <span className="block text-xs text-ink-3">{t("chosen.by", { owner: c.owner ?? t("requests.noName"), date: date(c.at) })}</span>
                  <span className="mt-1 block text-xs text-amber">{t(`chosen.matched.${c.matched}`)}</span>
                </div>
                <Answer action={reviewCodeAction} id={c.id} checked={t("chosen.checked")} />
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {requests.length > 0 && (
        <Panel title={t("requests.title")}>
          <p className="mb-4 text-sm text-ink-2">{t("requests.help")}</p>
          <ul className="divide-y divide-hair" data-testid="code-requests">
            {requests.map((r) => (
              <li key={r.id} className="flex flex-col gap-4 py-4 text-sm">
                <div>
                  <span className="block font-mono font-medium">{r.code}</span>
                  <span className="block text-xs text-ink-3">{t("requests.by", { person: r.person ?? t("requests.noName"), owner: r.owner ?? t("requests.noName"), date: date(r.requested_at) })}</span>
                  <span className={`mt-1 block text-xs ${r.name_like ? "text-ice" : "text-amber"}`}>{t(r.name_like ? "requests.match" : "requests.noMatch")}</span>
                  <span className="mt-2 block">{r.grounds.map((g) => tk(`ground.${g}`)).join(", ")}</span>
                  {r.details && <span className="mt-1 block whitespace-pre-wrap break-words text-ink-2">{r.details}</span>}
                </div>
                <Answer action={answerRequestAction} id={r.id} checked={t("requests.checked")} />
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title={t("codes.title")}>
        <p className="mb-4 text-sm text-ink-2">{t("codes.help")}</p>
        {dropped.length === 0 ? <p className="text-ink-2">{t("codes.empty")}</p> : (
          <ul className="divide-y divide-hair" data-testid="dropped-codes">
            {dropped.map((c) => (
              <li key={c.code} className="flex flex-wrap items-start gap-x-6 gap-y-3 py-4 text-sm">
                <span className="min-w-0 flex-1 basis-60">
                  <span className="block font-mono font-medium">{c.code}</span>
                  <span className="block text-xs text-ink-3">{t("codes.since", { owner: c.owner ?? t("codes.noOwner"), date: date(c.review_from) })}</span>
                  <span className={`mt-1 block text-xs ${c.reuse === "released" ? "text-ice" : "text-amber"}`}>
                    {t(c.reuse === "blocked" && c.name_like ? "codes.state.name" : `codes.state.${c.reuse ?? "open"}`)}
                  </span>
                </span>
                {c.reuse !== "released" && (
                  <ReferralForm action={decideCodeAction} submitLabel={t("codes.release")}>
                    <input type="hidden" name="code" value={c.code} />
                    <input type="hidden" name="reuse" value="released" />
                    <label className="flex max-w-xs items-start gap-3 text-xs">
                      <input type="checkbox" name="general" required className="size-5 shrink-0 accent-blue" />
                      <span>{t("codes.general")}</span>
                    </label>
                  </ReferralForm>
                )}
                {c.reuse !== "blocked" && (
                  <ReferralForm action={decideCodeAction} submitLabel={t("codes.block")}>
                    <input type="hidden" name="code" value={c.code} />
                    <input type="hidden" name="reuse" value="blocked" />
                  </ReferralForm>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={t("remove.title")}>
        <p className="mb-4 text-sm text-ink-2">{t("remove.help")}</p>
        <ReferralForm action={removeCodeAction} submitLabel={t("remove.submit")} variant="danger">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">{t("remove.code")}
              <input name="code" required maxLength={32} autoComplete="off" autoCapitalize="none" spellCheck={false} className={`${inputClass} font-mono`} /></label>
            <label className="flex flex-col gap-1 text-sm">{t("remove.next")}
              <input name="next" maxLength={32} autoComplete="off" autoCapitalize="none" spellCheck={false} className={`${inputClass} font-mono`} /></label>
          </div>
          <label className="flex flex-col gap-1 text-sm">{t("requests.reason")}
            <input name="reason" required maxLength={500} className={inputClass} /></label>
        </ReferralForm>
        {chosen.recent.length > 0 && (
          <details className="mt-4 text-sm">
            <summary className="min-h-11 cursor-pointer py-2 text-ice">{t("remove.recent", { count: chosen.recent.length })}</summary>
            <ul className="divide-y divide-hair">
              {chosen.recent.map((c) => (
                <li key={c.code} className="py-2"><span className="font-mono">{c.code}</span>
                  <span className="block text-xs text-ink-3">{t("chosen.by", { owner: c.owner ?? t("requests.noName"), date: date(c.at) })}</span></li>
              ))}
            </ul>
          </details>
        )}
      </Panel>
    </>
  );
}

// Approve (after ticking what was checked) or deny (with a reason they read).
async function Answer({ action, id, checked }: { action: typeof reviewCodeAction; id: string | number; checked: string }) {
  const t = await getTranslations("referrals.program.requests");
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <ReferralForm action={action} submitLabel={t("approve")}>
        <input type="hidden" name="request" value={id} />
        <input type="hidden" name="answer" value="approve" />
        <label className="flex items-start gap-3 text-xs">
          <input type="checkbox" name="checked" required className="size-5 shrink-0 accent-blue" />
          <span>{checked}</span>
        </label>
      </ReferralForm>
      <ReferralForm action={action} submitLabel={t("deny")}>
        <input type="hidden" name="request" value={id} />
        <input type="hidden" name="answer" value="deny" />
        <label className="flex flex-col gap-1 text-xs">{t("reason")}
          <input name="reason" required maxLength={500} className={inputClass} /></label>
      </ReferralForm>
    </div>
  );
}
