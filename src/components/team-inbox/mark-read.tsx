"use client";
// Invisible helper on the team's conversation page: once the conversation
// has been shown, record "read up to now" for this team member, which clears
// its blue dot in the inbox and lowers the number on "Messages" in the menu.
import { useEffect } from "react";
import { markTeamThreadRead } from "@/lib/team-inbox/actions";

export function TeamMarkRead({ threadId, latest }: { threadId: string; latest: string | null }) {
  // Runs again when a newer message appears while the page is open.
  useEffect(() => {
    void markTeamThreadRead(threadId);
  }, [threadId, latest]);
  return null;
}
