// Where a website chat stands, as a small coloured pill. Used in the list of
// website chats and on a chat's own page.
import { useTranslations } from "next-intl";
import { Pill } from "@/components/team/parts";
import type { ChatStatus } from "@/lib/intake/team-chats";

const TONES = { waiting: "amber", booked: "blue", lead: "ice", open: "neutral", done: "neutral" } as const satisfies Record<ChatStatus, string>;

export function ChatPill({ status }: { status: ChatStatus }) {
  const t = useTranslations("intake.chats.status");
  // One line always, so the pill keeps its shape in the narrow table on a phone.
  return <Pill tone={TONES[status]}><span className="whitespace-nowrap">{t(status)}</span></Pill>;
}
