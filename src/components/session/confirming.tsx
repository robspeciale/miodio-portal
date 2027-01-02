"use client";
// Back from Stripe: looks again every 3 seconds until the payment is known.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Box } from "@/components/orders/ui";

const TRIES = 40; // two minutes

export function Confirming() {
  const t = useTranslations("session.confirming");
  const router = useRouter();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (tries >= TRIES) return;
    const timer = setTimeout(() => { router.refresh(); setTries(tries + 1); }, 3000);
    return () => clearTimeout(timer);
  }, [tries, router]);
  return <Box title={t("title")}><p role="status" className="text-ink-2">{tries >= TRIES ? t("slow") : t("text")}</p></Box>;
}
