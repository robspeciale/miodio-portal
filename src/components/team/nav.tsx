"use client";
// The team's pages, and the side menu that lists the everyday ones.
//
// Every page has a "group". Four groups make up the side menu on the left.
// The fifth, "account", holds the pages about yourself and the portal's
// settings: those sit in the menu behind your round picture at the top right
// (user-menu.tsx) or in the tabs on the Settings page (settings-head.tsx).
//
// It runs in the browser to know which page is open (to highlight it) and
// whether more of the list is hidden above or below. Which pages show is
// decided on the server (portal.tsx), from the person's permissions.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  AiIcon, AuditIcon, BellIcon, CalendarIcon, ChatIcon, ClientsIcon, DashboardIcon, GlobeIcon, LeadsIcon, OrdersIcon, PeopleIcon,
  PersonIcon, QuotesIcon, SettingsIcon, TemplatesIcon, ViewAsIcon,
} from "./icons";
import { BillingIcon } from "@/components/billing/icons";
import { NewWorkIcon } from "@/components/new-work/icons";
import { ContentIcon } from "@/components/toolkit/icons";
import { ReferIcon } from "@/components/referrals/icons";
import { OpsIcon } from "@/components/ops/icons";
import { PipelineIcon } from "@/components/pipeline/icons";

// The side menu's groups, from top to bottom.
export const MENU_GROUPS = ["overview", "sales", "clients", "tools"] as const;

// All pages, in the order they are shown. "needs" names the permission flag a
// person must have to get the page; "exact" means pages underneath it do not
// light it up (every team page is under /team).
export const ITEMS = [
  { href: "/team", key: "dashboard", group: "overview", Icon: DashboardIcon, exact: true },
  // The ops dashboard. Every team member gets it: admins see the whole
  // business there, a manager only their own workload.
  { href: "/team/dashboard", key: "ops", group: "overview", Icon: OpsIcon },

  { href: "/team/leads", key: "leads", group: "sales", Icon: LeadsIcon },
  { href: "/team/pipeline", key: "pipeline", group: "sales", Icon: PipelineIcon },
  { href: "/team/calendar", key: "calendar", group: "sales", Icon: CalendarIcon },
  { href: "/team/quotes", key: "quotes", group: "sales", Icon: QuotesIcon },

  { href: "/team/clients", key: "clients", group: "clients", Icon: ClientsIcon },
  { href: "/team/messages", key: "messages", group: "clients", Icon: ChatIcon },
  // Orders placed without a call: someone checks each before it is built.
  { href: "/team/orders", key: "orders", group: "clients", Icon: OrdersIcon },
  // New-work requests from clients.
  { href: "/team/new-work", key: "newWork", group: "clients", Icon: NewWorkIcon },
  { href: "/team/billing", key: "billing", group: "clients", Icon: BillingIcon },

  { href: "/team/templates", key: "templates", group: "tools", Icon: TemplatesIcon, needs: "templates" },
  // Content > Toolkit, Newsletter and Help. Same right as templates
  // (content.manage), so it shares that flag.
  { href: "/team/content", key: "content", group: "tools", Icon: ContentIcon, needs: "templates" },
  { href: "/team/ai", key: "ai", group: "tools", Icon: AiIcon, needs: "ai" },
  // Referrals: affiliates.manage or rewards.manage.
  { href: "/team/affiliates", key: "affiliates", group: "tools", Icon: ReferIcon, needs: "affiliates" },

  { href: "/account/profile", key: "profile", group: "account", Icon: PersonIcon },
  { href: "/account/security", key: "settings", group: "account", Icon: SettingsIcon },
  // Team settings: lists the whole team uses (the standard MCC bots first).
  // Every team member reads it; only settings.manage changes it.
  { href: "/team/settings", key: "teamSettings", group: "account", Icon: PeopleIcon },
  { href: "/account/notifications", key: "alertSettings", group: "account", Icon: BellIcon },
  { href: "/account/language", key: "language", group: "account", Icon: GlobeIcon },
  { href: "/team/view-as", key: "viewAs", group: "account", Icon: ViewAsIcon, needs: "viewAs" },
  // These two are tabs on the Settings page.
  { href: "/team/audit", key: "audit", group: "account", Icon: AuditIcon, needs: "audit" },
  // Data retention: retention.manage or data.export.
  { href: "/team/data-retention", key: "dataRetention", group: "account", Icon: AuditIcon, needs: "retention" },
] as const;

// Which pages only some people get (audit.view, impersonate.view_as,
// content.manage for templates, llm.manage or ops.view for the AI pages).
export type NavShow = {
  audit: boolean; viewAs: boolean; templates?: boolean; ai: boolean; affiliates?: boolean; retention?: boolean;
};

// The pages this person gets, with their labels. Shared by the side menu, the
// avatar menu and the quick search (src/components/search/quick-search.tsx),
// so a page is always findable wherever it sits.
export function useNavEntries(show: NavShow) {
  const t = useTranslations("team.nav");
  // Some features keep their menu label with the rest of their own words.
  const billing = useTranslations("billing");
  const agreements = useTranslations("agreements.nav");
  const newWork = useTranslations("newWork");
  const orders = useTranslations("orders");
  const toolkit = useTranslations("toolkit.nav");
  const referrals = useTranslations("referrals");
  const ops = useTranslations("ops");
  const pipeline = useTranslations("pipeline");
  const retention = useTranslations("retention");
  const calendar = useTranslations("calendar");
  const translation = useTranslations("translation.menu");
  const label = (key: (typeof ITEMS)[number]["key"]) => {
    switch (key) {
      case "ops": return ops("nav");
      case "pipeline": return pipeline("nav");
      case "calendar": return calendar("nav");
      case "dataRetention": return retention("nav");
      case "affiliates": return referrals("teamNav");
      case "billing": return billing("nav");
      case "quotes": case "templates": return agreements(key);
      case "newWork": return newWork("nav");
      case "orders": return orders("nav");
      case "content": return toolkit("content");
      case "language": return translation("language");
      default: return t(key);
    }
  };
  return ITEMS.filter((item) => !("needs" in item) || show[item.needs])
    .map((item) => ({ ...item, label: label(item.key) }));
}

type Props = {
  show: NavShow;
  // The small number on Leads: held Strategy Sessions waiting for a decision.
  heldSessions: number;
  // The small number on Messages: conversations with something new for
  // this person (src/lib/team-inbox/queries.ts). Optional, 0 when absent.
  unreadMessages?: number;
};

// Where more of the list is hidden, and the soft fade drawn at that edge.
// The list has no scroll bar, so the fade is what says "there is more".
const FADE = {
  none: "",
  down: "[mask-image:linear-gradient(#000_calc(100%-56px),transparent)]",
  up: "[mask-image:linear-gradient(transparent,#000_40px)]",
  both: "[mask-image:linear-gradient(transparent,#000_40px,#000_calc(100%-56px),transparent)]",
} as const;

// The "rail" classes below fold the menu into a narrow strip of icons. The
// strip is switched on by data-state="rail" on the menu around this list
// (frame.tsx), and only on computers (lg:).
export function TeamNav({ show, heldSessions, unreadMessages = 0 }: Props) {
  const t = useTranslations("team.nav");
  const entries = useNavEntries(show);
  const pathname = usePathname();
  const list = useRef<HTMLElement>(null);
  const [more, setMore] = useState<keyof typeof FADE>("none");

  // Works out whether anything is hidden above or below. 4 pixels of slack,
  // because browsers round scroll positions.
  const measure = useCallback(() => {
    const el = list.current;
    if (!el) return;
    const up = el.scrollTop > 4;
    const down = el.scrollHeight - el.clientHeight - el.scrollTop > 4;
    setMore(up && down ? "both" : up ? "up" : down ? "down" : "none");
  }, []);

  // Measures once at the start and again whenever the window changes size.
  useEffect(() => {
    if (!list.current) return;
    const watcher = new ResizeObserver(measure);
    watcher.observe(list.current);
    return () => watcher.disconnect();
  }, [measure]);

  return (
    <nav ref={list} aria-label={t("label")} onScroll={measure} data-more={more}
      className={`flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain px-3 pt-0.5 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${FADE[more]}`}>
      {MENU_GROUPS.map((group) => {
        const items = entries.filter((item) => item.group === group);
        // Nothing in this group for this person: leave out its heading too.
        if (items.length === 0) return null;
        return (
          <div key={group} className="shrink-0">
            {/* The group's name. In the icon strip a thin line takes its place. */}
            <p id={`menu-${group}`} className="relative px-[13px] pt-1 pb-1 text-xs whitespace-nowrap text-ink-3">
              <span className="transition-opacity duration-150 motion-reduce:transition-none lg:group-data-[state=rail]/menu:opacity-0">{t(`groups.${group}`)}</span>
              <span aria-hidden="true" className="absolute inset-x-3.5 top-1/2 h-px bg-hair opacity-0 transition-opacity duration-150 motion-reduce:transition-none lg:group-data-[state=rail]/menu:opacity-100" />
            </p>
            <ul aria-labelledby={`menu-${group}`} className="flex flex-col gap-px">
              {items.map((item) => {
                const { href, key, Icon, label } = item;
                const open = "exact" in item ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
                const badge = key === "leads" ? heldSessions : key === "messages" ? unreadMessages : 0;
                return (
                  <li key={href}>
                    {/* Taller rows on phones and tablets, so they are easy to tap. */}
                    <Link href={href} aria-current={open ? "page" : undefined}
                      className={`relative flex h-11 items-center gap-3 overflow-hidden rounded-[10px] px-[13px] text-sm whitespace-nowrap transition-colors lg:h-[34px] [&>svg]:size-[18px] [&>svg]:shrink-0 ${
                        open ? "bg-surface-2 font-medium text-ink [&>svg]:text-ice" : "text-ink-2 hover:bg-surface-2 hover:text-ink"
                      }`}>
                      <Icon />
                      <span className="flex-1 transition-opacity duration-150 motion-reduce:transition-none lg:group-data-[state=rail]/menu:opacity-0">{label}</span>
                      {badge > 0 && (
                        <>
                          <span className="min-w-5 rounded-full border border-amber/30 bg-amber/10 px-1.5 text-center font-mono text-xs leading-5 text-amber">
                            {t("badge", { count: badge })}
                          </span>
                          {/* The icon strip has no room for the number: a dot on the icon instead. */}
                          <span aria-hidden="true" className="absolute top-1.5 left-[27px] size-2 rounded-full bg-amber opacity-0 lg:group-data-[state=rail]/menu:opacity-100" />
                        </>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
