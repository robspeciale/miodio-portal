"use client";
// Shows a new set of recovery codes, once: the 10 codes, buttons to copy them
// or download them as a .txt file, and "I've saved my codes" to move on.
// The codes live only in this page's memory; leaving the page forgets them.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Notice, primaryButton, secondaryButton } from "@/components/auth/form-bits";

// doneHref: where "I've saved my codes" goes. Without it, onDone is called.
export function CodesSheet({ codes, doneHref, onDone }: { codes: string[]; doneHref?: string; onDone?: () => void }) {
  const t = useTranslations("recovery");
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  // The copied and downloaded text: a short heading, then one code per line.
  const text = [t("fileHeading"), "", ...codes, ""].join("\n");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // The browser refused (for example no permission): the codes are still
      // on screen and in the download.
    }
  }

  function done() {
    if (doneHref) {
      router.push(doneHref);
      router.refresh();
    } else {
      onDone?.();
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Notice>{t("sheetIntro")}</Notice>
      <ol data-testid="recovery-codes"
        className="grid grid-cols-2 gap-2 rounded-xl border border-hair bg-surface-2 p-4 font-mono text-base">
        {codes.map((code) => (
          <li key={code} data-code={code} className="select-all text-center tracking-wider">{code}</li>
        ))}
      </ol>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={copy} className={secondaryButton}>
          {copied ? t("copied") : t("copy")}
        </button>
        {/* A plain download link: the file is built here, in the browser. */}
        <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`} download="miodio-recovery-codes.txt"
          className={secondaryButton}>
          {t("download")}
        </a>
      </div>
      <p className="text-sm text-ink-2">{t("replacedNote")}</p>
      <button type="button" onClick={done} className={primaryButton}>{t("saved")}</button>
    </div>
  );
}
