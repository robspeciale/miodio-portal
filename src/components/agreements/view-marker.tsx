"use client";
// Records "viewed" in the agreement's signing trail once the page is on the
// person's screen (not when a link is merely prefetched). The database keeps
// one "viewed" per person and agreement, and ignores the team and anyone
// viewing as the client, so calling it on every visit is fine.
import { useEffect } from "react";
import { markViewed } from "@/lib/agreements/client-actions";

export function ViewMarker({ contractId }: { contractId: string }) {
  useEffect(() => {
    void markViewed(contractId);
  }, [contractId]);
  return null;
}
