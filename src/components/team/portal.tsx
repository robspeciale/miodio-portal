// The team portal around a page, filled with this person's details: which
// menu entries they get, the numbers on "Leads" and "Messages", the number on
// the alerts bell, their name and photo, and how they left the side menu.
//
// Used by every team page (src/app/(team)/layout.tsx) and by the account
// pages when a team member opens them (src/components/account/account-frame.tsx).
// It does not decide who gets in: whoever uses it checks that first.
import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { MENU_COOKIE, parsePinned } from "@/lib/team/menu-pin";
import { getMe, listHeldSessions } from "@/lib/team/queries";
import { getMyPhoto } from "@/lib/profile/queries";
import { countUnreadAlerts } from "@/lib/alerts/queries";
import { inboxUnreadCount } from "@/lib/team-inbox/queries";
import { TeamShell } from "./shell";

export async function TeamPortal({ children }: { children: ReactNode }) {
  const { state, email } = await getAuth();
  const [me, photo, audit, viewAs, addClient, held, unreadAlerts, unreadMessages, templates, llm, ops, affiliates, rewards, retention, exportRight] = await Promise.all([
    getMe(), getMyPhoto(), can("audit.view"), can("impersonate.view_as"), can("clients.manage"), listHeldSessions(), countUnreadAlerts(),
    inboxUnreadCount(), can("content.manage"), can("llm.manage"), can("ops.view"), can("affiliates.manage"), can("rewards.manage"),
    can("retention.manage"), can("data.export"),
  ]);

  return (
    <TeamShell name={me?.name ?? email} role={me?.role ?? state.staffRole} photo={photo}
      menuPinned={parsePinned((await cookies()).get(MENU_COOKIE)?.value)}
      show={{ audit, viewAs, addClient, templates, ai: llm || ops, affiliates: affiliates || rewards, retention: retention || exportRight }}
      heldSessions={held.length} unreadAlerts={unreadAlerts} unreadMessages={unreadMessages}>
      {children}
    </TeamShell>
  );
}
