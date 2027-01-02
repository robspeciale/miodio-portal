"use client";
// "Strategy Session" on the portal's order page: opens its own page.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Box, outline, useMoney } from "@/components/orders/ui";
import { startPortalSession } from "@/lib/orders/portal-actions";

export function SessionCard({ remoteCents, onsiteCents }: { remoteCents: number; onsiteCents: number }) {
  const t = useTranslations("orderNew");
  const money = useMoney();
  const router = useRouter();
  const [note, setNote] = useState<string | null>(null);
  const [busy, run] = useTransition();
  return (
    <Box title={t("session.title")}>
      <p className="text-ink-2">{t("session.text", { remote: money(remoteCents), onsite: money(onsiteCents) })}</p>
      <p className="mt-4"><button type="button" disabled={busy} className={outline} onClick={() => run(async () => {
        const r = await startPortalSession(null).catch(() => ({ status: "failed" as const }));
        if (r.status === "ok") router.push(r.path); else setNote(t(`errors.${r.status}`));
      })}>{busy ? t("session.opening") : t("session.button")}</button></p>
      {note && <p role="alert" className="mt-3 text-sm text-red">{note}</p>}
    </Box>
  );
}
