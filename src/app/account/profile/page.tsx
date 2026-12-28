// /account/profile: a team member's own name, photo and email, opened from
// the menu behind the round picture. Clients have no profile page; they are
// sent to their security page.
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { AccountFrame, inTeamPortal } from "@/components/account/account-frame";
import { getMe, getMyPhoto } from "@/lib/team/queries";
import { ProfileForm } from "./profile-form";

export default async function ProfilePage() {
  const { email, state } = await guardPage("/account/profile");
  if (!(await inTeamPortal())) redirect("/account/security");
  const t = await getTranslations("team.profile");
  const [me, photo] = await Promise.all([getMe(), getMyPhoto()]);

  return (
    <AccountFrame title={t("title")} subtitle={t("subtitle")}>
      <ProfileForm name={me?.name ?? ""} email={email} role={me?.role ?? state.staffRole ?? "manager"} photo={photo} />
    </AccountFrame>
  );
}
