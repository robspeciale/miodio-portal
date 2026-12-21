"use client";
// Pick a PDF; the browser works out its SHA-256 (the file stays on this
// computer) and asks the server whether MioDio sealed exactly that file.
import { useState, useTransition, type ChangeEvent } from "react";
import { useTranslations } from "next-intl";
import { verifyDocument, type VerifyResult } from "@/lib/agreements/verify-actions";
import { ErrorNote, Notice } from "@/components/auth/form-bits";

// SHA-256 of the file's bytes, as lowercase hex.
async function sha256Of(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// A time as "December 13, 2026, 1:28 PM" in the visitor's own time zone.
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" }) : "";

export function VerifyForm() {
  const t = useTranslations("verify");
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setResult(null);
    setHash(null);
    if (!file) return;
    start(async () => {
      const sha = await sha256Of(file);
      setHash(sha);
      setResult(await verifyDocument(sha));
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-2 text-sm">
        {t("choose")}
        <input type="file" accept="application/pdf,.pdf" onChange={onFile} disabled={pending} data-testid="verify-file" />
      </label>
      {pending && <p className="text-sm text-ink-3">{t("checking")}</p>}
      {hash && <p className="break-all text-xs text-ink-3">SHA-256: {hash}</p>}
      {result?.status === "match" && (
        <Notice>
          <span className="flex flex-col gap-1" data-testid="verify-match">
            <strong>{t("match")}</strong>
            <span>{t("matchTitle", { title: result.title })}</span>
            <span>{t("matchSigned", { company: result.clientCompany, name: result.signerName ?? "", when: when(result.signedAt) })}</span>
            {result.sealedAt && <span>{t("matchSealed", { when: when(result.sealedAt) })}</span>}
            {result.timestampAt
              ? <span>{t("matchTimestamp", { when: when(result.timestampAt), authority: result.timestampAuthority ?? "" })}</span>
              : <span>{t("noTimestamp")}</span>}
          </span>
        </Notice>
      )}
      {result?.status === "noMatch" && <ErrorNote>{t("noMatch")}</ErrorNote>}
      {result?.status === "tooMany" && <ErrorNote>{t("tooMany")}</ErrorNote>}
      {result?.status === "failed" && <ErrorNote>{t("failed")}</ErrorNote>}
    </div>
  );
}
