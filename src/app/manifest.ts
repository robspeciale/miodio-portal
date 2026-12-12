// The web app manifest (served at /manifest.webmanifest). It is what makes
// the portal installable: the browser reads the name, icons and colors from
// it, and "standalone" opens it full screen, without the address bar, like
// any app (Build spec: "Installable app"). Next.js links it from every page.
//
// The icons are PNGs in public/icons/, drawn from the MioDio mark by
// scripts/make-icons.ts.
import type { MetadataRoute } from "next";
import { createTranslator } from "next-intl";
import messages from "../../messages/en.json";
import { APP_BACKGROUND, APP_THEME } from "../lib/pwa/colors";

// The manifest is one file for everyone, so it uses the English words
// directly rather than the visitor's language.
const t = createTranslator({ locale: "en", messages, namespace: "pwa.manifest" });

export default function manifest(): MetadataRoute.Manifest {
  return {
    // "id" keeps the installed app the same app even if start_url changes later.
    id: "/home",
    name: t("name"),
    short_name: t("shortName"),
    description: t("description"),
    // Opening the app goes to the client home. Team members are sent on to
    // their own dashboard by the usual sign-in rules (src/proxy.ts).
    start_url: "/home",
    scope: "/",
    display: "standalone",
    background_color: APP_BACKGROUND,
    theme_color: APP_THEME,
    categories: ["business", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      // Android cuts this one to its own shape (circle, squircle...).
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
