"use client";
// Registers the service worker (public/sw.js) once the page has loaded. It
// draws nothing. The worker is what shows push alerts and the offline page.
//
// It sits in the root layout (src/app/layout.tsx), so it runs on every page:
// the alert settings page (/account/notifications) lives outside the client
// and team frames but needs the worker too, and one place is simpler than
// keeping two frames in step. Registering is cheap and the browser does it
// only once; the worker itself never stores private pages.
import { useEffect } from "react";

// Registers the worker (or finds the one already registered) and waits until
// it is running. Also used by the phone alerts control.
// updateViaCache "none": always check for a newer sw.js instead of using a stored copy.
export async function registerWorker(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  return navigator.serviceWorker.ready;
}

export function RegisterServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return; // older browsers: no app features, nothing breaks
    registerWorker().catch(() => {
      // Not fatal: the portal works without it (only push and the offline page need it).
    });
  }, []);
  return null;
}
