"use client";
// The team menu on the left. It runs in the browser only to know which page
// is open (to highlight it). Which entries show is decided on the server
// (src/app/(team)/layout.tsx), from the person's permissions.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { AiIcon, AuditIcon, CalendarIcon, ChatIcon, ClientsIcon, DashboardIcon, LeadsIcon, QuotesIcon, SettingsIcon, TemplatesIcon, ViewAsIcon } from "./icons";
import { BillingIcon } from "@/components/billing/icons";
import { NewWorkIcon } from "@/components/new-work/icons";
import { ContentIcon } from "@/components/toolkit/icons";
import { ReferIcon } from "@/components/referrals/icons";
import { OpsIcon } from "@/components/ops/icons";
import { PipelineIcon } from "@/components/pipeline/icons";

// The entries. Audit log and View as client are built in their own pages
// (another part of the portal); Settings opens the person's own account
// settings until the team settings page exists.
export const ITEMS = [
  // The ops dashboard (label in ops.nav). Every team member gets it: admins
  // see the whole business there, a manager only their own workload.
  { href: "/team/dashboard", key: "ops", Icon: OpsIcon },
  { href: "/team", key: "dashboard", Icon: DashboardIcon, exact: true },
  { href: "/team/leads", key: "leads", Icon: LeadsIcon },
  // The pipeline board (label in pipeline.nav).
  { href: "/team/pipeline", key: "pipeline", Icon: PipelineIcon },
  // The booking calendar (label in calendar.nav).
  { href: "/team/calendar", key: "calendar", Icon: CalendarIcon },
  { href: "/team/clients", key: "clients", Icon: ClientsIcon },
  { href: "/team/messages", key: "messages", Icon: ChatIcon },
  // Billing's label lives in its own "billing" message namespace.
  { href: "/team/billing", key: "billing", Icon: BillingIcon },
  // Quotes and agreements (labels in agreements.nav, see below).
  { href: "/team/quotes", key: "quotes", Icon: QuotesIcon },
  // New-work requests from clients (label in newWork.nav).
  { href: "/team/new-work", key: "newWork", Icon: NewWorkIcon },
  { href: "/team/templates", key: "templates", Icon: TemplatesIcon, needs: "templates" },
  // Content > Toolkit, Newsletter and Help (label in toolkit.nav). Same right as
  // templates (content.manage), so it shares that flag.
  { href: "/team/content", key: "content", Icon: ContentIcon, needs: "templates" },
  { href: "/team/ai", key: "ai", Icon: AiIcon, needs: "ai" },
  // Referrals (label in referrals.teamNav): affiliates.manage or rewards.manage.
  { href: "/team/affiliates", key: "affiliates", Icon: ReferIcon, needs: "affiliates" },
  { href: "/team/audit", key: "audit", Icon: AuditIcon, needs: "audit" },
  { href: "/team/view-as", key: "viewAs", Icon: ViewAsIcon, needs: "viewAs" },
  // Data retention (label in retention.nav): retention.manage or data.export.
  { href: "/team/data-retention", key: "dataRetention", Icon: AuditIcon, needs: "retention" },
  // Team settings: lists the whole team uses (the standard MCC bots first).
  // Every team member reads it; only settings.manage changes it.
  { href: "/team/settings", key: "teamSettings", Icon: SettingsIcon },
  { href: "/account/security", key: "settings", Icon: SettingsIcon },
] as const;

type Props = {
  // Entries that only some roles get (audit.view, impersonate.view_as,
  // content.manage for templates, llm.manage or ops.view for the AI pages).
  show: { audit: boolean; viewAs: boolean; templates?: boolean; ai: boolean; affiliates?: boolean; retention?: boolean };
  // The small number on Leads: held Strategy Sessions waiting for a decision.
  heldSessions: number;
  // The small number on Messages: conversations with something new for
  // this person (src/lib/team-inbox/queries.ts). Optional, 0 when absent.
  unreadMessages?: number;
};

// The menu entries this person gets, with their labels. Shared with the
// quick search (src/components/search/quick-search.tsx), which lists the
// same pages.
export function useNavEntries(show: Props["show"]) {
  const t = useTranslations("team.nav");
  const tb = useTranslations("billing");
  // The quote and template entries keep their words in the agreements namespace,
  // and Billing's in the billing namespace.
  const a = useTranslations("agreements.nav");
  const nw = useTranslations("newWork");
  const tk = useTranslations("toolkit.nav");
  const r = useTranslations("referrals");
  const o = useTranslations("ops");
  const p = useTranslations("pipeline");
  const dr = useTranslations("retention");
  const cal = useTranslations("calendar");
  // Each piece keeps its menu label in its own namespace; the rest are in "nav".
  const label = (key: string) =>
    key === "ops" ? o("nav") : key === "pipeline" ? p("nav") : key === "calendar" ? cal("nav") : key === "dataRetention" ? dr("nav")
      : key === "affiliates" ? r("teamNav") : key === "billing" ? tb("nav") : key === "quotes" || key === "templates" ? a(key)
      : key === "newWork" ? nw("nav") : key === "content" ? tk("content") : t(key);
  return ITEMS.filter((item) => !("needs" in item) || show[item.needs as keyof typeof show])
    .map((item) => ({ ...item, label: label(item.key) }));
}

export function TeamNav({ show, heldSessions, unreadMessages = 0 }: Props) {
  const t = useTranslations("team.nav");
  const entries = useNavEntries(show);
  const pathname = usePathname();

  return (
    <nav aria-label={t("label")}>
      <ul className="flex flex-col gap-0.5">
        {entries.map((item) => {
          const { href, key, Icon, label } = item;
          const open = "exact" in item ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
          const badge = key === "leads" ? heldSessions : key === "messages" ? unreadMessages : 0;
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={open ? "page" : undefined}
                className={`relative flex items-center gap-3 rounded-xl border px-3 py-2 text-sm transition-colors ${
                  open ? "border-hair bg-surface-2 text-ink" : "border-transparent text-ink-2 hover:bg-surface hover:text-ink"
                }`}
              >
                {/* The thin blue bar on the left edge marks the open page. */}
                {open && <span aria-hidden="true" className="absolute -left-4 top-2 bottom-2 w-0.5 rounded-full bg-blue" />}
                <Icon />
                <span className="flex-1">{label}</span>
                {badge > 0 && (
                  <span className="min-w-5 rounded-full border border-amber/30 bg-amber/10 px-1.5 text-center font-mono text-xs leading-5 text-amber">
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
