// Account security, for everyone signed in (clients and the team).
//
//   How you sign in         email, password, Google, passkeys
//   Two-step verification   authenticator apps, security keys, recovery codes
//
// Clients choose what they use; team members must keep at least one second
// step (Rob's rule).
//
// Changing anything needs proof of who you are from the last 15 minutes. So a
// button such as "Change email" opens this page again with "?edit=email": if
// the proof is recent the form is shown, otherwise /account/confirm asks first
// and then comes back here. The server actions check the same rule again.
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { guardPage } from "@/lib/auth/session";
import { homeFor } from "@/lib/auth/route-for";
import { needsConfirm, pendingEmailChange, readEdit } from "@/lib/auth/fresh";
import { securityKeysOn } from "@/lib/auth/security-keys";
import { myMethods, type Method } from "@/lib/auth/two-factor";
import { AuthShell } from "@/components/auth/auth-shell";
import { AccountFrame, inTeamPortal } from "@/components/account/account-frame";
import { ErrorNote, Notice } from "@/components/auth/form-bits";
import { CodesIcon, FingerprintIcon, GoogleIcon, KeyIcon, LockIcon, MailIcon, PhoneIcon } from "@/components/auth/icons";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { RegenerateForm } from "@/components/recovery/regenerate-form";
import { AddApp, AddKey, AddPasskey, ChangeEmail, ConnectGoogle, DisconnectGoogle, RemoveButton, RenamePasskey } from "./security-controls";
import { Group, Item, Row, smallButton } from "./rows";

// "?done=..." after a change: which message to show (words under auth.security).
const DONE = {
  password: "passwordDone", app: "appAddDone", "app-removed": "appRemoved",
  key: "keyAdded", "key-removed": "keyRemoved",
  passkey: "passkeyAdded", "passkey-removed": "passkeyRemoved", "passkey-renamed": "passkeyRenamed",
  google: "googleDone", "google-removed": "googleRemoved", "email-asked": "emailAsked",
} as const;
// The same, for the recovery codes messages (namespace "recovery").
const RECOVERY_DONE = { recovered: "recoveredSecurity", codes: "done" } as const;
// "?problem=..." after a trip to Google that did not work out.
const PROBLEMS = { "google-taken": "googleTaken", "google-failed": "googleFailed" } as const;

const pick = <T extends object>(list: T, key: unknown): T[keyof T] | null =>
  typeof key === "string" && Object.hasOwn(list, key) ? list[key as keyof T] : null;

export default async function SecurityPage({ searchParams }: PageProps<"/account/security">) {
  const { supabase, claims, state, email } = await guardPage("/account/security");
  const t = await getTranslations("auth.security");
  const c = await getTranslations("auth.common");
  const v = await getTranslations("viewAs");
  const r = await getTranslations("recovery");
  const tabs = await getTranslations("team.settingsTabs");

  // Viewing as a client: security settings are hidden (the plan's view-as
  // rules). These would be the superadmin's own, not the client's.
  if (state.viewingAs) {
    return (
      <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={v("hidden")} wide>
        <Link href={homeFor(state)} className="text-sm text-ice hover:underline">{c("backHome")}</Link>
      </AuthShell>
    );
  }

  const query = await searchParams;
  const edit = readEdit(query.edit);
  const stale = needsConfirm(claims, state);
  if (edit && stale) redirect(`/account/confirm?to=${edit}`);

  const format = await getFormatter();
  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });
  const notice = pick(DONE, query.done);
  const recoveryNotice = pick(RECOVERY_DONE, query.done);
  const problem = pick(PROBLEMS, query.problem);

  // All of this comes from Supabase Auth, for this person only. The recovery
  // codes count comes from the database (never the codes).
  const [{ data: me }, methods, { data: passkeyList }, { data: codes }] = await Promise.all([
    supabase.auth.getUser(),
    myMethods(supabase),
    supabase.auth.passkey.list(),
    supabase.rpc("recovery_codes_status").single<{ total: number; remaining: number; created_at: string | null }>(),
  ]);
  const user = me.user;
  const { apps, keys } = methods;
  const passkeys = passkeyList ?? [];
  const team = !!state.staffRole;
  const twoStep = apps.length + keys.length;
  const canRemoveMethod = !(team && twoStep <= 1); // a team member's last one stays

  // An email change that is waiting for its links to be clicked (they last an hour).
  const pendingEmail = pendingEmailChange(user);
  const hasPassword = user?.user_metadata?.password_set === true;
  const google = user?.identities?.find((i) => i.provider === "google");
  const googleEmail = typeof google?.identity_data?.email === "string" ? google.identity_data.email : null;
  const onlyGoogle = !!google && (user?.identities?.length ?? 0) < 2;

  // A link that opens one of the forms on this page (after the check, if due).
  const editLink = (to: string, label: string) => (
    <Link href={`/account/security?edit=${to}`} prefetch={false} scroll={false} className={smallButton}>{label}</Link>
  );
  const methodItem = (m: Method, kind: "app" | "key") => (
    <Item key={m.id} title={m.name ?? t(kind === "app" ? "appUnnamed" : "keyUnnamed")} detail={t("added", { date: date(m.created_at) })}>
      {canRemoveMethod && <RemoveButton kind="method" id={m.id} />}
    </Item>
  );

  return (
    <AccountFrame eyebrow={t("eyebrow")} title={team ? tabs("security") : t("title")} subtitle={t("subtitle")} settingsTab>
      <div className="flex flex-col gap-8">
        {notice && <Notice>{t(notice)}</Notice>}
        {recoveryNotice && <Notice>{r(recoveryNotice)}</Notice>}
        {edit === "manage" && <Notice>{t("confirmed")}</Notice>}
        {problem && <ErrorNote>{t(problem)}</ErrorNote>}

        {/* ---- How you sign in ---- */}
        <Group title={t("signInTitle")}>
          <Row icon={<MailIcon />} title={t("emailTitle")} detail={<span className="break-all">{user?.email ?? email}</span>}
            action={edit !== "email" && editLink("email", t("emailChange"))}>
            {pendingEmail && edit !== "email" && (
              <p className="text-sm text-amber" data-testid="email-pending">{t("emailPending", { from: user?.email ?? email, to: pendingEmail })}</p>
            )}
            {edit === "email" && <ChangeEmail />}
          </Row>

          <Row icon={<LockIcon />} title={t("passwordTitle")} detail={hasPassword ? t("passwordOn") : t("passwordOff")}
            action={<Link href="/auth/set-password?from=security" prefetch={false} className={smallButton}>{hasPassword ? t("passwordChange") : t("passwordSet")}</Link>} />

          <Row icon={<GoogleIcon />} title={t("googleTitle")}
            detail={google ? (googleEmail ? t("googleOnAs", { email: googleEmail }) : t("googleOn")) : t("googleOff")}
            action={!google ? (stale ? editLink("google", t("googleConnect")) : <ConnectGoogle />) : !onlyGoogle && <DisconnectGoogle />}>
            {onlyGoogle && <p className="text-sm text-ink-3">{t("googleOnly")}</p>}
          </Row>

          <Row icon={<FingerprintIcon />} title={t("passkeyTitle")} detail={team ? t("passkeyBodyTeam") : t("passkeyBody")}
            action={stale ? editLink("passkey", t("passkeyAdd")) : <AddPasskey />}>
            {passkeys.length > 0 && (
              <ul className="flex flex-col gap-2">
                {passkeys.map((p) => (
                  <Item key={p.id} title={p.friendly_name || t("passkeyUnnamed")}
                    detail={t("added", { date: date(p.created_at) }) + (p.last_used_at ? `, ${t("passkeyLastUsed", { date: date(p.last_used_at) })}` : "")}>
                    {/* The key makes the box close once the new name is saved. */}
                    <RenamePasskey key={p.friendly_name ?? ""} id={p.id} name={p.friendly_name ?? ""} />
                    <RemoveButton kind="passkey" id={p.id} />
                  </Item>
                ))}
              </ul>
            )}
          </Row>
        </Group>

        {/* ---- Two-step verification ---- */}
        <Group title={t("twoStepTitle")} body={team ? t("twoStepBodyTeam") : t("twoStepBody")}
          badge={{ on: twoStep > 0, label: twoStep > 0 ? t("twoStepOn") : t("twoStepOff") }}>
          <Row icon={<PhoneIcon />} title={t("appTitle")} detail={t("appBody")}
            action={edit !== "app" && editLink("app", t("appAdd"))}>
            {apps.length > 0 && <ul className="flex flex-col gap-2">{apps.map((a) => methodItem(a, "app"))}</ul>}
            {/* After a recovery code removed the old app, "edit=app" is already in the address. */}
            {edit === "app" && <AddApp />}
          </Row>

          {/* Hidden where Supabase does not offer it; keys already added always show. */}
          {(securityKeysOn() || keys.length > 0) && (
            <Row icon={<KeyIcon />} title={t("keyTitle")} detail={t("keyBody")}
              action={securityKeysOn() && edit !== "key" && editLink("key", t("keyAdd"))}>
              {keys.length > 0 && <ul className="flex flex-col gap-2">{keys.map((k) => methodItem(k, "key"))}</ul>}
              {securityKeysOn() && edit === "key" && <AddKey />}
            </Row>
          )}

          {/* Recovery codes: only useful with a second step to recover from. */}
          {twoStep > 0 && (
            <Row icon={<CodesIcon />} title={r("sectionTitle")} detail={r("sectionBody")}>
              <p className="text-sm text-ink-3" data-testid="recovery-status">
                {codes?.created_at
                  ? r("status", { remaining: codes.remaining, total: codes.total, date: date(codes.created_at) })
                  : r("none")}
                {codes?.created_at && codes.remaining <= 3 && <span className="text-amber"> {r("low")}</span>}
              </p>
              <RegenerateForm methods={methods} hasCodes={!!codes?.created_at} doneHref="/account/security?done=codes" />
            </Row>
          )}
        </Group>

        {/* Clients: who on the team opened their saved logins or viewed their portal. */}
        {!team && (
          <Link href="/account/access" className="text-sm text-ice hover:underline">{v("accessLink")}</Link>
        )}

        {/* The team portal has its own way home and its own Log out. */}
        {!(await inTeamPortal()) && (
          <div className="flex items-center justify-between">
            <Link href={homeFor(state)} className="text-sm text-ice hover:underline">{c("backHome")}</Link>
            <SignOutButton subtle />
          </div>
        )}
      </div>
    </AccountFrame>
  );
}
