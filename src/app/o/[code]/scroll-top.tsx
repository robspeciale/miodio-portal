"use client";
// Signing swaps the long signing part of the page for the "signed" note and
// the payment choices at the top. The browser would keep its old scroll
// position (near the bottom, where the Sign button was), so the signer would
// land below the payment choices. This tiny piece goes inside the "signed"
// note: when it first appears, it moves the page back to the top.
import { useEffect } from "react";

export function ScrollTop() {
  // Runs once, when the note first shows up on screen.
  useEffect(() => { window.scrollTo({ top: 0 }); }, []);
  return null; // draws nothing
}
