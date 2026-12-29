"use client";
// The recovery codes page's main box. Right after an authenticator app is set
// up, it asks the server once for a new set and shows it (once). Opened again
// later, it says the codes were already shown, and offers a new set (which
// needs a fresh authenticator code).
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { issueAfterSetup, type SetupResult } from "@/lib/recovery/actions";
import type { Methods } from "@/lib/auth/two-factor";
import { ErrorNote, Notice } from "@/components/auth/form-bits";
import { CodesSheet } from "./codes-sheet";
import { RegenerateForm } from "./regenerate-form";

export function SetupCodes({ doneHref, methods }: { doneHref: string; methods: Methods }) {
  const t = useTranslations("recovery");
  const e = useTranslations("recovery.errors");
  const [result, setResult] = useState<SetupResult | null>(null);

  // Ask once, when the box first appears. (The ref stops React's development
  // double-run from asking twice.)
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    issueAfterSetup().then(setResult, () => setResult({ error: "generic" }));
  }, []);

  if (!result) return <p className="text-ink-2">{t("loading")}</p>;
  if ("codes" in result) return <CodesSheet codes={result.codes} doneHref={doneHref} />;
  if ("error" in result) return <ErrorNote>{e(result.error)}</ErrorNote>;
  if (result.status === "noApp") {
    return <Link href="/account/security" className="text-sm text-ice hover:underline">{t("noApp")}</Link>;
  }
  return (
    <div className="flex flex-col gap-4">
      {result.status === "current" && <Notice>{t("current")}</Notice>}
      <RegenerateForm methods={methods} hasCodes={result.status === "current"} startOpen={result.status === "needsCode"} doneHref={doneHref} />
      <Link href={doneHref} className="text-center text-sm text-ice hover:underline">{t("continue")}</Link>
    </div>
  );
}
