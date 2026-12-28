// Account security, for everyone signed in: a password, authenticator apps
// (two-factor) and passkeys. Clients choose; team members must keep at least one app.
// People with an app also see their recovery codes (how many are left) and
// can make a new set, after a fresh code.
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { guardPage } from "@/lib/auth/session";
import { homeFor } from "@/lib/auth/route-for";
import { AuthShell } from "@/components/auth/auth-shell";
import { AccountFrame, inTeamPortal } from "@/components/account/account-frame";
import { Notice, secondaryButton } from "@/components/auth/form-bits";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { AddApp, AddPasskey, RemoveForm } from "./security-controls";
import { RegenerateForm } from "@/components/recovery/regenerate-form";

// "?done=..." after a change: which message to show.
const DONE = { password: "passwordDone", app: "appAddDone", "app-removed": "appRemoved", passkey: "passkeyAdded", "passkey-removed": "passkeyRemoved" } as const;
// The same, for the recovery codes messages (namespace "recovery").
const RECOVERY_DONE = { recovered: "recoveredSecurity", codes: "done" } as const;

export default async function SecurityPage({ searchParams }: PageProps<"/account/security">) {
  const { supabase, state } = await guardPage("/account/security");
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
  const format = await getFormatter();
  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });

  const done = (await searchParams).done;
  const notice = typeof done === "string" && done in DONE ? DONE[done as keyof typeof DONE] : null;
  const recoveryNotice = typeof done === "string" && done in RECOVERY_DONE ? RECOVERY_DONE[done as keyof typeof RECOVERY_DONE] : null;

  // Both lists come from Supabase Auth (not the database), for this person only.
  // The recovery codes count comes from the database (never the codes).
  const [{ data: factors }, { data: passkeys }, { data: codes }] = await Promise.all([
    supabase.auth.mfa.listFactors(),
    supabase.auth.passkey.list(),
    supabase.rpc("recovery_codes_status").single<{ total: number; remaining: number; created_at: string | null }>(),
  ]);
  const apps = factors?.totp ?? [];
  const team = !!state.staffRole;

  return (
    <AccountFrame eyebrow={t("eyebrow")} title={team ? tabs("security") : t("title")} subtitle={t("subtitle")} settingsTab>
      <div className="flex flex-col gap-8">
        {notice && <Notice>{t(notice)}</Notice>}
        {recoveryNotice && <Notice>{r(recoveryNotice)}</Notice>}

        {/* Password: for people who signed in by email link or Google and want
            one, or who want to change theirs. The set-password page asks for
            a two-factor code first when the account has one. */}
        <section className="flex flex-col gap-3">
          <h2 className="font-display text-lg font-semibold">{t("passwordTitle")}</h2>
          <p className="text-sm text-ink-2">{t("passwordBody")}</p>
          <Link href="/auth/set-password?from=security" className={`text-center ${secondaryButton}`}>{t("passwordButton")}</Link>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="font-display text-lg font-semibold">{t("appTitle")}</h2>
          <p className="text-sm text-ink-2">{team ? t("appBodyTeam") : t("appBody")}</p>
          {apps.length === 0 && <p className="text-sm text-ink-3">{t("appNone")}</p>}
          <ul className="flex flex-col gap-2">
            {apps.map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-3 rounded-xl border border-hair bg-surface-2 px-4 py-3">
                <span className="text-sm">{t("appAdded", { date: date(f.created_at) })}</span>
                {/* A team member's only app cannot be removed (Rob's rule). */}
                {!(team && apps.length <= 1) && <RemoveForm kind="app" id={f.id} />}
              </li>
            ))}
          </ul>
          {/* After a recovery code removed the old app: the setup box is already open. */}
          <AddApp startOpen={done === "recovered" && apps.length === 0} />
        </section>

        {/* Recovery codes: for anyone with an authenticator app. */}
        {apps.length > 0 && (
          <section className="flex flex-col gap-3">
            <h2 className="font-display text-lg font-semibold">{r("sectionTitle")}</h2>
            <p className="text-sm text-ink-2">{r("sectionBody")}</p>
            <p className="text-sm text-ink-3" data-testid="recovery-status">
              {codes?.created_at
                ? r("status", { remaining: codes.remaining, total: codes.total, date: date(codes.created_at) })
                : r("none")}
              {codes?.created_at && codes.remaining <= 3 && <span className="text-amber"> {r("low")}</span>}
            </p>
            <RegenerateForm hasCodes={!!codes?.created_at} doneHref="/account/security?done=codes" />
          </section>
        )}

        <section className="flex flex-col gap-3">
          <h2 className="font-display text-lg font-semibold">{t("passkeyTitle")}</h2>
          <p className="text-sm text-ink-2">{team ? t("passkeyBodyTeam") : t("passkeyBody")}</p>
          {(passkeys ?? []).length === 0 && <p className="text-sm text-ink-3">{t("passkeyNone")}</p>}
          <ul className="flex flex-col gap-2">
            {(passkeys ?? []).map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 rounded-xl border border-hair bg-surface-2 px-4 py-3">
                <span className="text-sm">
                  {t("passkeyItem", { date: date(p.created_at) })}
                  {p.last_used_at && <span className="text-ink-3">, {t("passkeyLastUsed", { date: date(p.last_used_at) })}</span>}
                </span>
                <RemoveForm kind="passkey" id={p.id} />
              </li>
            ))}
          </ul>
          <AddPasskey />
        </section>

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
