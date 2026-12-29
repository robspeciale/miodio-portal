// The frame around the account pages (Profile, Sign-in and security, Alerts,
// Language). Who opens them decides how they look:
//   * a team member gets them inside the team portal, with the side menu and
//     the top bar, like any other team page;
//   * a client gets the single card in the middle (AuthShell), as before. So
//     does a superadmin who is viewing the portal as a client.
import type { ReactNode } from "react";
import { getAuth } from "@/lib/auth/session";
import { TEAM_HOME, homeFor } from "@/lib/auth/route-for";
import { AuthShell } from "@/components/auth/auth-shell";
import { TeamPortal } from "@/components/team/portal";
import { SettingsHead } from "@/components/team/settings-head";
import { PageHeader } from "@/components/team/parts";

// Is this person using the team portal right now? (A team member, past
// two-factor, and not viewing as a client.) Pages use it to leave out what
// the portal around them already offers, such as "Back to home".
export async function inTeamPortal(): Promise<boolean> {
  const { state } = await getAuth();
  return state.signedIn && homeFor(state) === TEAM_HOME;
}

type Props = {
  eyebrow?: string;       // the small line above the title, on the single card only
  title: string;
  subtitle?: string;
  settingsTab?: boolean;  // true: this is the first tab of the team's Settings page
  children: ReactNode;
};

export async function AccountFrame({ eyebrow = "", title, subtitle, settingsTab, children }: Props) {
  if (!(await inTeamPortal())) {
    return <AuthShell eyebrow={eyebrow} title={title} subtitle={subtitle} wide>{children}</AuthShell>;
  }
  return (
    <TeamPortal>
      {settingsTab && <SettingsHead current="security" />}
      <PageHeader title={title} summary={subtitle} section={settingsTab} />
      <div className="max-w-2xl rounded-2xl border border-hair bg-surface p-5 sm:p-7">{children}</div>
    </TeamPortal>
  );
}
