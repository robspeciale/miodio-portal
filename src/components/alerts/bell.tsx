// The bell in the top bar (client and team portals): opens the alerts page
// and shows how many alerts are unread. A plain link, so it needs no
// JavaScript. The number comes from the layout (src/lib/alerts/queries.ts).
import Link from "next/link";
import { getTranslations } from "next-intl/server";

export async function AlertBell({ href, unread }: { href: "/alerts" | "/team/alerts"; unread: number }) {
  const t = await getTranslations("alerts.bell");
  // Big numbers are shortened on the badge; the full count is in the label.
  const badge = unread > 99 ? "99+" : String(unread);
  return (
    <Link href={href} aria-label={unread ? t("labelUnread", { count: unread }) : t("label")}
      data-testid="alert-bell"
      className="relative grid size-10 place-items-center rounded-full border border-hair bg-surface text-ink-2 hover:border-ink-3 hover:text-ink">
      <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z" />
        <path d="M10 20a2 2 0 0 0 4 0" />
      </svg>
      {unread > 0 && (
        <span aria-hidden="true"
          className="absolute -top-1 -right-1 min-w-5 rounded-full bg-blue px-1.5 text-center font-mono text-[11px] leading-5 text-white">
          {badge}
        </span>
      )}
    </Link>
  );
}
