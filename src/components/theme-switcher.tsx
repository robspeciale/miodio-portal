"use client";
// Three buttons (Dark, Light, System) that switch the theme instantly
// and save the choice in a cookie for a year.
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { THEMES, saveThemeCookie, type Theme } from "@/lib/theme";
import { AuthGlass } from "@/components/auth/auth-glass";

// Turns a saved choice into the theme actually shown ("system" follows the device).
function resolve(theme: Theme): "dark" | "light" {
  if (theme !== "system") return theme;
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

// "initial" is the saved choice, read from the cookie on the server.
// "glass": the picked button becomes blue liquid glass (used on the sign-in
// and sign-up pages, where every button is glass; see auth-glass.tsx).
export function ThemeSwitcher({ initial, glass = false }: { initial: Theme; glass?: boolean }) {
  const t = useTranslations("theme");
  const [theme, setTheme] = useState<Theme>(initial);

  // While "system" is chosen, follow the device if it switches modes.
  useEffect(() => {
    if (theme !== "system") return;
    const mq = matchMedia("(prefers-color-scheme: light)");
    const onChange = () => document.documentElement.setAttribute("data-theme", resolve("system"));
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);

  function choose(next: Theme) {
    setTheme(next);
    saveThemeCookie(next);
    document.documentElement.setAttribute("data-theme", resolve(next));
  }

  return (
    <div role="radiogroup" aria-label={t("label")} className="inline-flex gap-1 rounded-full border border-hair bg-surface p-1">
      {THEMES.map((name) => (
        <button
          key={name}
          type="button"
          role="radio"
          aria-checked={theme === name}
          onClick={() => choose(name)}
          data-glass-host={glass && theme === name ? "" : undefined}
          className={`rounded-full px-3 py-1 font-mono text-xs transition-colors ${
            theme === name ? "bg-blue text-white" : "text-ink-2 hover:text-ink"
          }`}
        >
          {glass && theme === name && <AuthGlass kind="primary" />}
          {t(name)}
        </button>
      ))}
    </div>
  );
}
