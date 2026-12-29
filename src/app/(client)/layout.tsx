// The client portal's frame (route group "(client)": the folder name in
// brackets groups these pages without changing their addresses, so
// src/app/(client)/home/page.tsx is still /home).
//
// Who gets in: signed-in clients only. Signed-out visitors go to sign-in;
// team members go to their dashboard (or their two-factor step first); a
// client who added an authenticator app enters its code first. These are the
// same rules src/proxy.ts applies (src/lib/auth/route-for.ts). Each page also
// checks again with guardPage, because a layout and its page are drawn side
// by side and the page must never rely on the layout alone.
import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { CLIENT_HOME, SIGN_IN, homeFor } from "@/lib/auth/route-for";
import { THEME_COOKIE, parseTheme } from "@/lib/theme";
import { getCounts, getCurrentOrg } from "@/lib/client/queries";
import { countUnreadAlerts } from "@/lib/alerts/queries";
import { getMyName, getMyPhoto } from "@/lib/profile/queries";
import { ClientShell } from "@/components/client/shell";

export default async function ClientLayout({ children }: { children: ReactNode }) {
  const { state, email } = await getAuth();
  if (!state.signedIn) redirect(SIGN_IN);
  // homeFor gives the team dashboard (or a two-factor step) for team members,
  // and the code page for a client who still owes their code.
  const home = homeFor(state);
  if (home !== CLIENT_HOME) redirect(home);

  const org = await getCurrentOrg();
  // The menu badges: approvals waiting and unread conversations.
  const counts = org ? await getCounts(org.id) : { approvalsWaiting: 0, unreadThreads: 0 };
  // The person's own name and photo, for the round button at the top.
  const [name, photo] = await Promise.all([getMyName(), getMyPhoto()]);
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  // The bell's number: the person's own unread alerts (none while viewing as).
  const unreadAlerts = state.viewingAs ? null : await countUnreadAlerts();

  return (
    <ClientShell orgName={org?.name ?? null} email={email} name={name} photo={photo} theme={theme}
      badges={{ approvals: counts.approvalsWaiting, messages: counts.unreadThreads }} unreadAlerts={unreadAlerts}>
      {children}
    </ClientShell>
  );
}
