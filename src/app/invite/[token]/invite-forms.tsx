"use client";
// The two buttons on the invitation page that talk to the server:
// "Accept and continue" and "Send me a fresh link".
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { acceptInvitation, resendInviteLink, type InviteState } from "@/lib/invitations/actions";
import { ErrorNote, Notice, primaryButton } from "@/components/auth/form-bits";

export function AcceptForm({ token }: { token: string }) {
  const t = useTranslations("invitations");
  const c = useTranslations("auth.common");
  const [state, action, pending] = useActionState(acceptInvitation, {} as InviteState);
  return (
    <form action={action} className="flex flex-col gap-3">
      {state.error && <ErrorNote>{t(`errors.${state.error}`)}</ErrorNote>}
      <input type="hidden" name="token" value={token} />
      <button type="submit" disabled={pending} className={primaryButton}>
        {pending ? c("working") : t("accept.accept")}
      </button>
    </form>
  );
}

export function FreshLinkForm({ token }: { token: string }) {
  const t = useTranslations("invitations");
  const c = useTranslations("auth.common");
  const [state, action, pending] = useActionState(resendInviteLink, {} as InviteState);
  if (state.freshSent) return <Notice>{t("accept.freshSent")}</Notice>;
  return (
    <form action={action} className="flex flex-col gap-3">
      {state.error && <ErrorNote>{t(`errors.${state.error}`)}</ErrorNote>}
      <input type="hidden" name="token" value={token} />
      <button type="submit" disabled={pending} className={primaryButton}>
        {pending ? c("working") : t("accept.sendFresh")}
      </button>
    </form>
  );
}
