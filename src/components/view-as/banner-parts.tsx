"use client";
// The two moving parts of the view-as banner (src/components/view-as/banner.tsx):
//   * Countdown: "ends in 27:14", ticking every second. When it reaches zero
//     the session is over (the database stops honouring it at the same
//     moment), so the browser goes to the view-as page, which says so.
//   * PageLogger: records each page the superadmin opens while viewing
//     (the plan: "every page opened is logged").
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { logViewAsPage } from "@/lib/view-as/actions";
import { mmss, secondsLeft } from "@/lib/view-as/cookie";

export function Countdown({ expiresAt, initialSeconds }: { expiresAt: number; initialSeconds: number }) {
  const t = useTranslations("viewAs.banner");
  // Starts from the server's count, so the first paint needs no clock here.
  const [left, setLeft] = useState(initialSeconds);
  const router = useRouter();

  useEffect(() => {
    const timer = setInterval(() => {
      const s = secondsLeft(expiresAt);
      setLeft(s);
      if (s <= 0) {
        clearInterval(timer);
        // Go to the view-as page, and redraw everything (this banner
        // included) without the expired session. The browser has already
        // dropped the cookie: it was set to last exactly this long.
        router.replace("/team/view-as?ended=expired");
        router.refresh();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAt, router]);

  return <span className="font-mono tabular-nums">{t("endsIn", { time: mmss(left) })}</span>;
}

export function PageLogger() {
  const pathname = usePathname();
  useEffect(() => {
    // Fire and forget: a missing log line must never block the page.
    logViewAsPage(pathname).catch(() => {});
  }, [pathname]);
  return null;
}
