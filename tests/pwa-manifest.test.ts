// The installable app: the web app manifest (src/app/manifest.ts), its icons
// in public/icons/ and the service worker file (public/sw.js).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "../src/app/manifest";
import { APP_BACKGROUND, APP_THEME } from "../src/lib/pwa/colors";

const root = join(__dirname, "..");
// A PNG's width and height sit at fixed places in its header.
function pngSize(file: string) {
  const bytes = readFileSync(join(root, "public", file));
  expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

describe("web app manifest", () => {
  const m = manifest();

  it("opens full screen on the client home, under the MioDio name", () => {
    expect(m).toMatchObject({ name: "MioDio Portal", short_name: "MioDio", start_url: "/home", id: "/home", scope: "/", display: "standalone" });
  });

  it("uses the dark theme's page color from globals.css", () => {
    const css = readFileSync(join(root, "src/app/globals.css"), "utf8");
    const darkBg = css.match(/\[data-theme="dark"\][^}]*--bg:\s*(#[0-9a-f]{6})/i)?.[1];
    expect(darkBg).toBeTruthy();
    expect(APP_BACKGROUND).toBe(darkBg);
    expect(APP_THEME).toBe(darkBg);
    expect(m.background_color).toBe(darkBg);
    expect(m.theme_color).toBe(darkBg);
  });

  it("lists 192 and 512 pixel icons and a maskable one, and each file is really that size", () => {
    expect(m.icons?.map((i) => [i.sizes, i.purpose])).toEqual([["192x192", "any"], ["512x512", "any"], ["512x512", "maskable"]]);
    for (const icon of m.icons ?? []) expect(pngSize(icon.src), icon.src).toBe(icon.sizes);
    expect(pngSize("/icons/apple-touch-icon.png")).toBe("180x180");
    expect(pngSize("/icons/badge-96.png")).toBe("96x96");
  });
});

describe("service worker (public/sw.js)", () => {
  const sw = readFileSync(join(root, "public/sw.js"), "utf8");
  // The code without its comments, so the checks look at what it does.
  const code = sw.replace(/\/\/.*$/gm, "");

  it("handles push alerts, taps on them and the offline page", () => {
    for (const event of ["install", "activate", "fetch", "push", "notificationclick"]) {
      expect(code).toContain(`addEventListener("${event}"`);
    }
  });

  it("stores only the offline page and its stylesheets, never portal pages", () => {
    // The only writes to the cache: the offline page, and addAll of its stylesheets.
    expect(code.match(/cache\.put\(/g)).toHaveLength(1);
    expect(code).toContain("cache.put(OFFLINE_URL, response)");
    expect(code).toContain("cache.addAll([...new Set(styles)])");
    // The stylesheets are picked from the offline page's own links, .css only.
    expect(code).toContain(String.raw`/href="(\/_next\/static\/[^"]+\.css)"/g`);
  });

  it("opens only pages inside the portal from an alert", () => {
    // Runs the worker's own safeLink function on its own.
    const source = code.match(/function safeLink[\s\S]*?\n}/)?.[0];
    expect(source).toBeTruthy();
    const safeLink = new Function(`${source}; return safeLink;`)() as (link: unknown) => string;
    expect(safeLink("/approvals/1")).toBe("/approvals/1");
    for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "", null, 42]) {
      expect(safeLink(bad), String(bad)).toBe("/home");
    }
  });
});
