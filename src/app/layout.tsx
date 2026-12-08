// The outer frame of every page: <html>, fonts, theme and translations.
import type { Metadata } from "next";
import { headers } from "next/headers";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { themeScript } from "@/lib/theme";
import { ViewAsBanner } from "@/components/view-as/banner";
import "./globals.css";

// Page title and description come from the translation files.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: t("title"), description: t("description"), robots: { index: false } };
}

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
      </body>
    </html>
  );
}
