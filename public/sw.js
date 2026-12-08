// The portal's service worker: a small script the browser keeps running in
// the background for the installed app. It does three things only:
//   1. shows a push alert when one arrives (the "push" event);
//   2. opens the right page when the person taps the alert;
//   3. shows a small "you are offline" page when a page cannot load.
//
// It deliberately caches NOTHING else. Portal pages are private and differ
// per person, so keeping copies of them on the device could show one
// person's data to the next person using it. Only the offline page (which
// holds no personal data) and its stylesheet are stored.
//
// It is registered by src/components/pwa/register-service-worker.tsx.
// Plain JavaScript on purpose: the browser loads this file as it is.

// Change the version when the offline page changes, so old copies are dropped.
const CACHE = "miodio-offline-v1";
const OFFLINE_URL = "/offline";

// Install: save the offline page, plus the stylesheets it links to, so it
// looks right with no connection.
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const response = await fetch(OFFLINE_URL, { cache: "no-store" });
    if (!response.ok) return;
    const html = await response.clone().text();
    const styles = [...html.matchAll(/href="(\/_next\/static\/[^"]+\.css)"/g)].map((m) => m[1]);
    await cache.put(OFFLINE_URL, response);
    await cache.addAll([...new Set(styles)]);
  })());
  // Use the new version right away instead of waiting for every tab to close.
  self.skipWaiting();
});

// Activate: delete caches left by older versions, and take charge of open tabs.
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

// Page loads: always go to the network (never a stored copy). Only when the
// network fails for a whole page is the offline page shown instead. The
// offline page's stylesheets are served from the cache too.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () => (await caches.match(OFFLINE_URL)) || Response.error()));
    return;
  }
  const url = new URL(request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith("/_next/static/") && url.pathname.endsWith(".css")) {
    event.respondWith(fetch(request).catch(async () => (await caches.match(request)) || Response.error()));
  }
});

// Only pages inside the portal may be opened from an alert ("/approvals/1"),
// never another site ("//evil.example" or "https://...").
function safeLink(link) {
  return typeof link === "string" && /^\/(?![/\\])/.test(link) ? link : "/home";
}

// A push alert arrived (sent by src/lib/push/send.ts). Its content is
// { title, body, link, tag }. Browsers require that every push shows an alert.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  event.waitUntil(self.registration.showNotification(data.title || "MioDio", {
    body: data.body || "",
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    // The same tag replaces an older alert about the same thing instead of stacking.
    tag: data.tag || undefined,
    data: { link: safeLink(data.link) },
  }));
});

// The person tapped the alert: bring the portal forward on that page, or
// open it if it is not running.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(safeLink(event.notification.data && event.notification.data.link), self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const win of windows) {
      if (new URL(win.url).origin !== self.location.origin) continue;
      await win.focus();
      if ("navigate" in win) await win.navigate(target);
      return;
    }
    await self.clients.openWindow(target);
  })());
});
