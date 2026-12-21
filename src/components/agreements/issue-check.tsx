"use client";
// The last check before a proposal goes out (option D, step 3).
// The Issue button does not issue straight away: it opens a window with the
// client's page exactly as they will see it (computer or phone size) and a
// plain list of what pressing Issue does. Only the button inside the window,
// which is the page's real issue form (`children`), sends anything.
import { useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { formatCents } from "@/lib/agreements/money";
import { ProposalPreview, type PreviewData, type PreviewDevice } from "./proposal-preview";

export function IssueCheck({ data, signerEmail, agreement, disabled, buttonClass, children }: {
  data: PreviewData; // the saved proposal (it can't change once approved)
  signerEmail: string;
  agreement: string; // the agreement's title
  disabled: boolean; // something is still missing, so it can't be issued
  buttonClass: string;
  children: ReactNode; // the issue form with its submit button
}) {
  const t = useTranslations("agreements.team.layout");
  const box = useRef<HTMLDialogElement>(null);
  const [device, setDevice] = useState<PreviewDevice>("desktop");
  const deposit = Math.round((data.totalCents * data.depositPercent) / 100);
  const seg = (d: PreviewDevice, label: string) => (
    <button type="button" onClick={() => setDevice(d)} aria-pressed={device === d}
      className={`rounded-md px-2.5 py-1 text-xs font-medium ${device === d ? "bg-surface-2 text-ink" : "text-ink-3 hover:text-ink"}`}>{label}</button>
  );

  return (
    <>
      <button type="button" className={buttonClass} disabled={disabled} onClick={() => box.current?.showModal()}>{t("issueOpen")}</button>
      {/* A native <dialog>: Esc closes it and the page behind can't be clicked. */}
      <dialog ref={box} aria-label={t("issueTitle")}
        className="m-auto max-h-[92dvh] w-[min(1100px,94vw)] overflow-y-auto rounded-2xl border border-hair bg-bg p-5 text-ink backdrop:bg-black/60">
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <p className="text-sm font-medium">{t("previewTitle")}</p>
              <span className="ml-auto flex rounded-lg border border-hair p-0.5">{seg("desktop", t("desktop"))}{seg("phone", t("phone"))}</span>
            </div>
            <ProposalPreview data={data} device={device} />
          </div>
          <div className="flex flex-col gap-4 lg:sticky lg:top-0">
            <h2 className="font-display text-lg font-semibold">{t("issueTitle")}</h2>
            <p className="text-sm text-ink-2">{t("issueIntro")}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-ink-3">{t("to")}</dt><dd className="break-all text-right">{signerEmail}</dd>
              <dt className="text-ink-3">{t("total")}</dt><dd className="text-right font-mono">{formatCents(data.totalCents)}</dd>
              <dt className="text-ink-3">{t("dueAtSigning")}</dt><dd className="text-right font-mono">{formatCents(deposit)} ({data.depositPercent}%)</dd>
              <dt className="text-ink-3">{t("agreement")}</dt><dd className="text-right">{agreement}</dd>
            </dl>
            <div className="border-t border-hair pt-4">
              <p className="mb-2 text-sm font-medium">{t("whatHappens")}</p>
              <ul className="flex flex-col gap-2 text-sm text-ink-2">
                {(["happensLink", "happensEmail", "happensLock", "happensSign"] as const).map((k) => (
                  <li key={k} className="flex gap-2"><span aria-hidden="true" className="text-mint">✓</span>{t(k)}</li>
                ))}
              </ul>
            </div>
            {data.isTest && <p className="text-sm font-medium text-amber">{t("issueTest")}</p>}
            <div className="flex flex-col gap-2">
              {children}
              <button type="button" onClick={() => box.current?.close()}
                className="inline-flex items-center justify-center rounded-lg border border-hair bg-surface-2 px-3 py-2 text-sm hover:border-ink-3">{t("backToEditing")}</button>
            </div>
          </div>
        </div>
      </dialog>
    </>
  );
}
