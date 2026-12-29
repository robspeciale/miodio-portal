"use client";
// "Send portal invite" for someone who booked a call (Team > Calendar and the
// lead's page). Nobody gets an invitation by booking: the team decides when.
// Shows what is true now: not invited yet, invited, or already has access.
import { useActionState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { invitePersonOnCall, type InviteState } from "@/lib/invitations/actions";
import type { PortalAccess } from "@/lib/invitations/access";

export function PortalInvite({ bookingId, access, className }: { bookingId: string; access: PortalAccess; className: string }) {
  const t = useTranslations("invitations");
  const format = useFormatter();
  const [result, send, busy] = useActionState<InviteState, FormData>(invitePersonOnCall, {});
  if (access.state === "in") return <p className="text-sm text-ink-3">{t("call.in")}</p>;
  const invited = access.state === "invited";
  const problem = result.error || result.sent === "failed" || result.sent === "skipped_no_key";
  return (
    <form action={send} className="grid gap-2">
      <input type="hidden" name="booking" value={bookingId} />
      <button type="submit" disabled={busy} className={className}>{busy ? t("call.sending") : invited ? t("call.again") : t("call.send")}</button>
      <p role="status" className={`text-sm ${problem ? "text-amber" : "text-ink-3"}`}>
        {result.error ? t(`errors.${result.error}`)
          : problem ? t(`sent.${result.sent!}`)
          : invited ? t("call.invited", { date: format.dateTime(new Date(access.date), { month: "short", day: "numeric" }) })
          : t("call.hint")}
      </p>
    </form>
  );
}
