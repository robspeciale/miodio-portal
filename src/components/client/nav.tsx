"use client";
// The client portal's menu, in two shapes:
//   * "side": the list on the left of a computer screen;
//   * "tabs": the bar along the bottom of a phone screen.
// It runs in the browser only to know which page is open (to highlight it).
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { AgreementsIcon, ApprovalsIcon, FilesIcon, HelpIcon, HomeIcon, MessagesIcon, ProjectsIcon } from "./icons";
import { BillingIcon } from "@/components/billing/icons";
import { NewWorkIcon } from "@/components/new-work/icons";
import { ToolkitIcon } from "@/components/toolkit/icons";
import { ReferIcon } from "@/components/referrals/icons";

// The five sections. /approvals, /messages and /files are built separately.
const ITEMS = [
  { href: "/home", key: "home", Icon: HomeIcon },
  { href: "/projects", key: "projects", Icon: ProjectsIcon },
  { href: "/approvals", key: "approvals", Icon: ApprovalsIcon },
  { href: "/messages", key: "messages", Icon: MessagesIcon },
  { href: "/files", key: "files", Icon: FilesIcon },
  // Billing's label lives in its own "billing" message namespace.
  { href: "/billing", key: "billing", Icon: BillingIcon },
  // Quotes and agreements (its label lives in agreements.nav).
  { href: "/agreements", key: "agreements", Icon: AgreementsIcon },
  // Request new work (its label lives in newWork.nav).
  { href: "/new-work", key: "newWork", Icon: NewWorkIcon },
  // The help center (its label lives in help.nav).
  { href: "/help", key: "help", Icon: HelpIcon },
  // The free toolkit (its label lives in toolkit.nav).
  { href: "/toolkit", key: "toolkit", Icon: ToolkitIcon },
  // Refer and earn (its label lives in referrals.nav).
  { href: "/refer", key: "refer", Icon: ReferIcon },
] as const;

type Props = {
  variant: "side" | "tabs";
  // Numbers for the small badges (approvals waiting, unread conversations).
  badges: { approvals: number; messages: number };
};

export function ClientNav({ variant, badges }: Props) {
  const t = useTranslations("client.nav");
  // Billing and Agreements keep their labels in their own namespaces.
  const tb = useTranslations("billing");
  const a = useTranslations("agreements.nav");
  const nw = useTranslations("newWork");
  const th = useTranslations("help");
  const tk = useTranslations("toolkit.nav");
  const r = useTranslations("referrals");
  // Each piece keeps its menu label in its own namespace; the rest are in "nav".
  const label = (key: string) =>
    key === "billing" ? tb("nav") : key === "agreements" ? a(key) : key === "newWork" ? nw("nav")
      : key === "help" ? th("nav") : key === "toolkit" ? tk("toolkit") : key === "refer" ? r("nav") : t(key as "home");
  const pathname = usePathname();
  const isOpen = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const badgeFor = (key: string) => (key === "approvals" ? badges.approvals : key === "messages" ? badges.messages : 0);

  if (variant === "side") {
    return (
      <nav aria-label={t("label")}>
        <ul className="flex flex-col gap-1">
          {ITEMS.map(({ href, key, Icon }) => {
            const open = isOpen(href);
            const badge = badgeFor(key);
            return (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={open ? "page" : undefined}
                  className={`relative flex items-center gap-3 rounded-xl border px-3 py-2.5 text-[15px] transition-colors ${
                    open ? "border-hair bg-surface-2 text-ink" : "border-transparent text-ink-2 hover:bg-surface hover:text-ink"
                  }`}
                >
                  {/* The thin blue bar on the left edge marks the open page. */}
                  {open && <span aria-hidden="true" className="absolute -left-5 top-2 bottom-2 w-0.5 rounded-full bg-blue" />}
                  <Icon />
                  <span className="flex-1">{label(key)}</span>
                  {badge > 0 && (
                    <span className="min-w-5 rounded-full bg-blue px-1.5 text-center font-mono text-xs leading-5 text-white">
                      {t("badge", { count: badge })}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    );
  }

  return (
    <nav aria-label={t("label")}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-hair bg-bg/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden">
      <ul className="mx-auto flex max-w-xl">
        {ITEMS.map(({ href, key, Icon }) => {
          const open = isOpen(href);
          const badge = badgeFor(key);
          return (
            <li key={href} className="flex-1">
              <Link
                href={href}
                aria-current={open ? "page" : undefined}
                className={`flex flex-col items-center gap-1 pt-2.5 pb-2 text-[11px] font-medium ${open ? "text-blue" : "text-ink-3 hover:text-ink"}`}
              >
                <span className="relative">
                  <Icon />
                  {badge > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-4 rounded-full bg-blue px-1 text-center font-mono text-[10px] leading-4 text-white">
                      {t("badge", { count: badge })}
                    </span>
                  )}
                </span>
                {label(key)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
