// The outer frame of every page: <html>, fonts, theme and translations.
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { themeScript } from "@/lib/theme";
import { APP_THEME } from "@/lib/pwa/colors";
import { RegisterServiceWorker } from "@/components/pwa/register-service-worker";
import { ViewAsBanner } from "@/components/view-as/banner";
import "./globals.css";

// Page title and description come from the translation files.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  const pwa = await getTranslations("pwa.manifest");
  return {
    title: t("title"),
    description: t("description"),
    robots: { index: false },
    // iPhone and iPad: the icon and name used by "Add to Home Screen", and
    // open full screen from the home screen (the manifest says the same for
    // other phones; src/app/manifest.ts). "black": a solid status bar, so the
    // page never slides under the clock and battery.
    icons: { apple: "/icons/apple-touch-icon.png" },
    appleWebApp: { capable: true, title: pwa("shortName"), statusBarStyle: "black" },
  };
}

// The color of the phone's status bar and the browser's top bar (dark, the default theme).
export const viewport: Viewport = { themeColor: APP_THEME };

// Every page renders per request, because each one needs a fresh security nonce.
export const instant = false;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // The proxy put a one-time nonce in the request; our inline theme script must carry it
  // or the Content Security Policy will block it.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const locale = await getLocale();

  return (
    // suppressHydrationWarning: the theme script changes data-theme before React loads.
    <html lang={locale} data-theme="dark" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-dvh bg-bg text-ink">
        <NextIntlClientProvider>
          {/* While a superadmin views as a client: the read-only banner (else nothing). */}
          <ViewAsBanner />
          {children}
        </NextIntlClientProvider>
        {/* Turns on the phone app's background worker (push alerts, offline page). */}
        <RegisterServiceWorker />
      </body>
    </html>
  );
}
