// The team portal's frame (route group "(team)": the folder name in brackets
// groups these pages without changing their addresses, so
// src/app/(team)/team/leads/page.tsx is still /team/leads).
// The two-factor pages (/team/setup-2fa and /team/verify-2fa) stay outside
// this group on purpose: they are shown BEFORE two-factor, without the menu.
//
// Who gets in: team members whose sign-in passed two-factor. Everyone else
// is sent where src/lib/auth/route-for.ts says (sign-in, a two-factor step,
// or a client's home). src/proxy.ts applies the same rules first, and each
// page checks again with guardPage, because a layout and its page are drawn
// side by side and the page must never rely on the layout alone.
import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { SIGN_IN, TEAM_HOME, homeFor } from "@/lib/auth/route-for";
import { THEME_COOKIE, parseTheme } from "@/lib/theme";
import { getMe, listHeldSessions } from "@/lib/team/queries";
import { countUnreadAlerts } from "@/lib/alerts/queries";
import { inboxUnreadCount } from "@/lib/team-inbox/queries";
import { TeamShell } from "@/components/team/shell";

export default async function TeamLayout({ children }: { children: ReactNode }) {
  const { state, email } = await getAuth();
  if (!state.signedIn) redirect(SIGN_IN);
  // homeFor gives /team only to a team member who passed two-factor.
  const home = homeFor(state);
  if (home !== TEAM_HOME) redirect(home);

  // Who this is, which menu entries they get, the numbers on "Leads" and
  // "Messages", and the number on the alerts bell.
  const [me, audit, viewAs, addClient, held, unreadAlerts, unreadMessages, templates, llm, ops, affiliates, rewards, retention, exportRight] = await Promise.all([
    getMe(), can("audit.view"), can("impersonate.view_as"), can("clients.manage"), listHeldSessions(), countUnreadAlerts(),
    inboxUnreadCount(), can("content.manage"), can("llm.manage"), can("ops.view"), can("affiliates.manage"), can("rewards.manage"),
    can("retention.manage"), can("data.export"),
  ]);
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);

  return (
    <TeamShell name={me?.name ?? email} role={me?.role ?? state.staffRole} theme={theme}
      show={{ audit, viewAs, addClient, templates, ai: llm || ops, affiliates: affiliates || rewards, retention: retention || exportRight }} heldSessions={held.length} unreadAlerts={unreadAlerts}
      unreadMessages={unreadMessages}>
      {children}
    </TeamShell>
  );
}
