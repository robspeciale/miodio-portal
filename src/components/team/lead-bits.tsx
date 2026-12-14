// Small pieces for the leads screens: the deal-stage pill, the booking
// status pill and the Confirm / Decline buttons for a held Strategy Session.
import { getTranslations } from "next-intl/server";
import type { BookingStatus, Stage } from "@/lib/team/queries";
import { decideBooking } from "@/lib/team/actions";
import { Pill, buttonPrimary, buttonSecondary } from "./parts";

// The deal's column in the pipeline. Won is blue, lost is grey, open is ice.
export function StagePill({ stage }: { stage: Stage }) {
  return <Pill tone={stage.outcome === "won" ? "blue" : stage.outcome === "lost" ? "neutral" : "ice"}>{stage.name}</Pill>;
}

// A booking's status: held is amber (the team owes an answer).
export async function BookingPill({ status }: { status: BookingStatus }) {
  const t = await getTranslations("team.booking.status");
  const tone = status === "held" ? "amber" : status === "confirmed" ? "blue" : "neutral";
  return <Pill tone={tone}>{t(status)}</Pill>;
}

// Confirm or Decline a held Strategy Session. Two small forms that run the
// decideBooking server action (it works without JavaScript).
export async function DecideButtons({ bookingId, orgId }: { bookingId: string; orgId: string | null }) {
  const t = await getTranslations("team.booking");
  return (
    <div className="flex gap-2">
      {(["confirm", "decline"] as const).map((decision) => (
        <form key={decision} action={decideBooking}>
          <input type="hidden" name="booking" value={bookingId} />
          <input type="hidden" name="org" value={orgId ?? ""} />
          <input type="hidden" name="decision" value={decision} />
          <button type="submit" className={decision === "confirm" ? buttonPrimary : buttonSecondary}>{t(decision)}</button>
        </form>
      ))}
    </div>
  );
}
