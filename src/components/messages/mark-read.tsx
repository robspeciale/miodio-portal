"use client";
// Invisible helper on the thread page: once the thread has been shown,
// record "read up to now" for the signed-in person (public.thread_reads),
// which clears the unread dot in the list.
import { useEffect } from "react";
import { markThreadRead } from "@/lib/messages/actions";

export function MarkRead({ threadId, latest }: { threadId: string; latest: string | null }) {
  // Runs again when a newer message appears while the page is open.
  useEffect(() => {
    void markThreadRead(threadId);
  }, [threadId, latest]);
  return null;
}
