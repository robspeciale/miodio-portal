// Shared theme names and the cookie that remembers the visitor's choice.
export const THEMES = ["dark", "light", "system"] as const;
export type Theme = (typeof THEMES)[number];
export const THEME_COOKIE = "theme";

// Tiny script that runs in <head> before the page paints, so there is
// never a flash of the wrong theme. It reads the cookie and, for "system",
// asks the browser whether the device prefers light mode.
export const themeScript = `(function(){try{
var m=document.cookie.match(/(?:^|; )theme=(dark|light|system)/);
var t=m?m[1]:"dark";
if(t==="system"){t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";}
document.documentElement.setAttribute("data-theme",t);
}catch(e){}})();`;

// Turns any cookie value into a valid theme (unknown values fall back to dark).
export function parseTheme(value: string | undefined): Theme {
  return THEMES.includes(value as Theme) ? (value as Theme) : "dark";
}

// Finds the saved choice in the browser's cookie text ("theme=dark; ...").
export function themeFromCookies(cookies: string): Theme {
  return parseTheme(cookies.match(/(?:^|; )theme=([^;]*)/)?.[1]);
}

// Saves the visitor's choice in the browser for a year.
export function saveThemeCookie(theme: Theme) {
  document.cookie = `${THEME_COOKIE}=${theme}; path=/; max-age=31536000; samesite=lax; secure`;
}
