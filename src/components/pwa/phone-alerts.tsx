"use client";
// The "Phone app" control on Settings > Alerts: turns push alerts on or off
// for THIS device (each phone or computer is turned on separately).
//
// Turning on:  ask the browser for permission -> subscribe at the browser's
//              push service with our public VAPID key -> save the address on
//              the server (savePushSubscription).
// Turning off: forget it on the server, then unsubscribe in the browser.
//
// iPhone and iPad only allow push for web apps added to the Home Screen, so
// there the control shows a short "Add to Home Screen first" guide instead.
// Which kinds of alert reach the phone is chosen with the Push switches in
// the alert table above it.
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { checkPushSubscription, removePushSubscription, savePushSubscription } from "@/lib/push/actions";
import { ErrorNote, Notice, secondaryButton, primaryButton } from "@/components/auth/form-bits";
import { registerWorker } from "./register-service-worker";

// The browser copy of the public VAPID key (same value as VAPID_PUBLIC_KEY).
const PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

type Status = "checking" | "unsupported" | "iosInstall" | "notConfigured" | "blocked" | "off" | "on";
type Problem = "notAllowed" | "saveFailed" | "removeFailed" | null;

// The key arrives as URL-safe base64 text; the browser wants raw bytes.
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

// Same key bytes? (If our key pair was ever replaced, old subscriptions no longer work.)
function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array) {
  if (!a || a.byteLength !== b.length) return false;
  const x = new Uint8Array(a);
  return x.every((v, i) => v === b[i]);
}

// iPhone or iPad (newer iPads say "Macintosh" but have a touch screen).
function isIos() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
}

// Opened from the Home Screen (installed), rather than in a browser tab?
function isInstalled() {
  return window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function PhoneAlerts({ anyPushOn }: { anyPushOn: boolean }) {
  const t = useTranslations("pwa.phone");
  const [status, setStatus] = useState<Status>("checking");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);

  // Find out, once, what this device can do and whether alerts are on here.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let next: Status;
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        next = isIos() && !isInstalled() ? "iosInstall" : "unsupported";
      } else if (!PUBLIC_KEY) {
        next = "notConfigured";
      } else if (Notification.permission === "denied") {
        next = "blocked";
      } else {
        const registration = await registerWorker();
        const sub = await registration.pushManager.getSubscription();
        next = sub && (await checkPushSubscription(sub.endpoint)) ? "on" : "off";
      }
      if (!cancelled) setStatus(next);
    })().catch(() => !cancelled && setStatus("off"));
    return () => { cancelled = true; };
  }, []);

  async function turnOn() {
    setBusy(true);
    setProblem(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        if (permission === "denied") setStatus("blocked");
        else setProblem("notAllowed");
        return;
      }
      const key = keyBytes(PUBLIC_KEY);
      const registration = await registerWorker();
      let sub = await registration.pushManager.getSubscription();
      // A subscription made with an older key cannot receive our alerts: replace it.
      if (sub && !sameKey(sub.options.applicationServerKey, key)) {
        await sub.unsubscribe();
        sub = null;
      }
      // userVisibleOnly: every push shows an alert (browsers require it).
      sub ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const result = await savePushSubscription(sub.toJSON());
      if (result.ok) setStatus("on");
      else setProblem("saveFailed");
    } catch {
      setProblem("saveFailed");
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    setProblem(null);
    try {
      const registration = await registerWorker();
      const sub = await registration.pushManager.getSubscription();
      if (sub) {
        const result = await removePushSubscription(sub.endpoint);
        if (!result.ok) {
          setProblem("removeFailed");
          return;
        }
        await sub.unsubscribe();
      }
      setStatus("off");
    } catch {
      setProblem("removeFailed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="phone-app-title" className="flex flex-col gap-4 border-t border-hair pt-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 id="phone-app-title" className="font-display font-semibold">{t("title")}</h2>
          {/* role=status: screen readers hear the change when alerts turn on or off. */}
          <p role="status" className="text-sm text-ink-3">
            {status === "on" || status === "off" ? t(status) : status === "checking" ? t("checking") : t("intro")}
          </p>
        </div>
        {status === "off" && (
          <button type="button" onClick={turnOn} disabled={busy} className={`${primaryButton} sm:w-auto`}>
            {busy ? t("working") : t("turnOn")}
          </button>
        )}
        {status === "on" && (
          <button type="button" onClick={turnOff} disabled={busy} className={`${secondaryButton} sm:w-auto`}>
            {busy ? t("working") : t("turnOff")}
          </button>
        )}
      </div>

      {status === "iosInstall" && (
        <div className="rounded-xl border border-hair bg-surface-2 p-4 text-sm">
          <p className="font-medium">{t("iosTitle")}</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-ink-2">
            <li>{t("iosStep1")}</li>
            <li>{t("iosStep2")}</li>
            <li>{t("iosStep3")}</li>
          </ol>
        </div>
      )}
      {status === "unsupported" && <Notice>{t("unsupported")}</Notice>}
      {status === "notConfigured" && <Notice>{t("notConfigured")}</Notice>}
      {status === "blocked" && <ErrorNote>{t("blocked")}</ErrorNote>}
      {status === "on" && !anyPushOn && <Notice>{t("choosePush")}</Notice>}
      {problem && <ErrorNote>{t(problem)}</ErrorNote>}
    </section>
  );
}
