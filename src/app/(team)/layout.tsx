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
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { SIGN_IN, TEAM_HOME, homeFor } from "@/lib/auth/route-for";
import { TeamPortal } from "@/components/team/portal";

export default async function TeamLayout({ children }: { children: ReactNode }) {
  const { state } = await getAuth();
  if (!state.signedIn) redirect(SIGN_IN);
  // homeFor gives /team only to a team member who passed two-factor.
  const home = homeFor(state);
  if (home !== TEAM_HOME) redirect(home);

  return <TeamPortal>{children}</TeamPortal>;
}
