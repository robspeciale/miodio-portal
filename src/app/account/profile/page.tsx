// /account/profile: a person's own name, photo and email, opened from the
// menu behind the round picture. The team and clients share this page: the
// team sees it inside the team portal, a client on a single card.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { homeFor } from "@/lib/auth/route-for";
import { AuthShell } from "@/components/auth/auth-shell";
import { AccountFrame, inTeamPortal } from "@/components/account/account-frame";
import { getMe } from "@/lib/team/queries";
import { getCurrentOrg } from "@/lib/client/queries";
import { getMyClientRole, getMyName, getMyPhoto } from "@/lib/profile/queries";
import { ProfileForm } from "./profile-form";

export default async function ProfilePage() {
  const { email, state } = await guardPage("/account/profile");
  const t = await getTranslations("profile");
  const c = await getTranslations("auth.common");
  const backHome = <Link href={homeFor(state)} className="text-sm text-ice hover:underline">{c("backHome")}</Link>;

  // Viewing as a client: this would be the superadmin's own profile.
  if (state.viewingAs) {
    const v = await getTranslations("viewAs");
    return <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={v("hidden")} wide>{backHome}</AuthShell>;
  }

  const photo = await getMyPhoto();
  if (await inTeamPortal()) {
    const me = await getMe();
    const role = me?.role ?? state.staffRole ?? "manager";
    return (
      <AccountFrame title={t("title")} subtitle={t("subtitle")}>
        <ProfileForm name={me?.name ?? ""} email={email} photo={photo} hint={t("hintTeam")}
          facts={[{ label: t("role"), value: t("roleName", { role }) }]} />
      </AccountFrame>
    );
  }

  // A client: their company and role are shown when they are linked to one.
  const [name, org] = await Promise.all([getMyName(), getCurrentOrg()]);
  const role = org && (await getMyClientRole(org.id));
  return (
    <AccountFrame eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")}>
      <div className="flex flex-col gap-6">
        <ProfileForm name={name ?? ""} email={email} photo={photo} hint={t("hintClient")}
          facts={org && role ? [{ label: t("company"), value: org.name }, { label: t("role"), value: t("roleName", { role }) }] : []} />
        <Link href="/account/close" className="text-sm text-ink-3 hover:underline">{t("close")}</Link>
        {backHome}
      </div>
    </AccountFrame>
  );
}
