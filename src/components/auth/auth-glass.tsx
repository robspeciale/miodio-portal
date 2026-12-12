"use client";
// Liquid glass for the sign-in and sign-up pages: the form panel, the buttons
// and the text fields. It is the same glass as on the website (the kit in
// src/components/liquid-glass, copied verbatim from the site, which copied it
// from github.com/bilalgursen/liquid-glass, MIT) with the website's settings,
// plus a light-mode version of each.
//
// How to use it: put <AuthGlass kind="..." /> as the FIRST child of a button
// or box, and give that box the attribute data-glass-host. The glass draws
// itself on a small canvas behind the box's content. Until the first glass
// frame is ready (or if it can't run), the box keeps its normal CSS look.
//
// It turns itself off (normal CSS look) when:
//   * the address has ?glass=0 (handy to compare with and without);
//   * the computer has no real graphics card (moving glass would make the
//     page slow there; our automated browser tests run like that too).
import { useEffect, useState } from "react";
import { GLASS_CSS, GlassLayer, type GlassOptics } from "@/components/liquid-glass/glass-layer";

// The glass kit adds a few CSS rules of its own (for example: once the glass
// shows, the button's normal background is hidden). It does that with a
// <style> tag, which the portal's security rules (CSP) block, because only
// tagged ("nonce") styles may run. So we hand the browser the same rules as a
// stylesheet built in code, which those rules allow. Done once per page.
let glassCssAdded = false;
function addGlassCss() {
  if (glassCssAdded || typeof document === "undefined") return;
  glassCssAdded = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(GLASS_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

export type GlassKind = "panel" | "button" | "primary" | "field";
type Mode = "dark" | "light";

// ---- Dark mode: the website's own settings --------------------------------

// The form panel: the same live "bezel" glass as the website's glass card and
// side menu (rounded glass edge that bends the fibers like a lens).
const PANEL_DARK: GlassOptics = {
  tintColor: "#060607", // the portal's dark page colour
  bendMode: "bezel", // a rounded glass edge that bends what is behind it
  bendDepth: 0.22, // narrow edge: no diagonal seam at the 28px corners
  refraction: 2.4, // how strongly the edge bends the fibers
  dispersion: 0.9, // rainbow colour split along the edge
  rimShine: 0.9, // bright light line around the rim
  light: 1, // glow, reflection and inner shading
  cursorLight: true, // the rim light leans toward the cursor
  borderAlpha: 0.22, // faint white line just inside the rim
};
// Normal buttons: navy glass with a thin ice-blue line (the site's buttons).
const BUTTON_DARK: GlassOptics = { tintColor: "#0a1222", borderColor: "#7cc4ff", borderAlpha: 0.5, borderWidth: 1 };
// Main buttons (Sign in, Create account): the site's blue "picked" glass.
const PRIMARY_DARK: GlassOptics = { tintColor: "#0b4fb0", borderColor: "#7cc4ff", borderAlpha: 0.95, borderWidth: 1.2 };
// Text fields: the site's frosted field glass, so typed text stays easy to read.
const FIELD_DARK: GlassOptics = {
  tintColor: "#05070c",
  outlineColor: "#000000",
  outlineAlpha: 0.13,
  outlineWidth: 0.85,
  inner: 0.25,
  reflection: 0.25,
  caustic: 0.25,
  rim: 0.75,
  mirror: 0.25,
  saturation: 2,
  borderColor: "#ffffff",
  borderAlpha: 0.18,
};

// ---- Light mode: the same glass, tinted white with blue lines -------------

const PANEL_LIGHT: GlassOptics = { ...PANEL_DARK, tintColor: "#f4f6fa", borderColor: "#ffffff", borderAlpha: 0.6 };
const BUTTON_LIGHT: GlassOptics = { tintColor: "#ffffff", borderColor: "#0a6cd6", borderAlpha: 0.3, borderWidth: 1 };
const PRIMARY_LIGHT: GlassOptics = { tintColor: "#0a6cd6", borderColor: "#ffffff", borderAlpha: 0.55, borderWidth: 1.2 };
const FIELD_LIGHT: GlassOptics = { ...FIELD_DARK, tintColor: "#ffffff", borderColor: "#0b1220", borderAlpha: 0.12, saturation: 1.2 };

/**
 * How solid each kind of glass is (0 = see-through, 1 = solid colour).
 * The panel is only very slightly see-through (Rob: the fibers should show,
 * but the form must never get drowned out). Rob (Dec 12) found the buttons
 * and fields too see-through, so they are mostly solid now: the glass shows
 * in the rim, the light and the press, with only a hint of the fibers.
 */
const TINT: Record<GlassKind, Record<Mode, number>> = {
  panel: { dark: 0.86, light: 0.86 },
  button: { dark: 0.78, light: 0.86 },
  primary: { dark: 0.85, light: 0.92 },
  field: { dark: 0.9, light: 0.93 },
};

const OPTICS: Record<GlassKind, Record<Mode, GlassOptics>> = {
  panel: { dark: PANEL_DARK, light: PANEL_LIGHT },
  button: { dark: BUTTON_DARK, light: BUTTON_LIGHT },
  primary: { dark: PRIMARY_DARK, light: PRIMARY_LIGHT },
  field: { dark: FIELD_DARK, light: FIELD_LIGHT },
};

/** True when this computer draws 3D without a real graphics card. */
function softwareGraphics(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    if (!gl) return true; // no 3D at all: the glass can't run
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const device = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
    gl.getExtension("WEBGL_lose_context")?.loseContext(); // free the test canvas
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(device);
  } catch {
    return true;
  }
}

/** Should the glass run here? Worked out once per page. */
let allowed: boolean | null = null;
function glassAllowed(): boolean {
  if (allowed === null) {
    const off = new URLSearchParams(window.location.search).get("glass") === "0";
    allowed = !off && !softwareGraphics();
  }
  return allowed;
}

/** The theme showing right now ("dark" or "light"), kept up to date when the visitor switches it. */
function useMode(): Mode {
  const [mode, setMode] = useState<Mode>("dark");
  useEffect(() => {
    const html = document.documentElement;
    const read = () => setMode(html.getAttribute("data-theme") === "light" ? "light" : "dark");
    read();
    // The theme switcher changes data-theme on <html>: watch for that.
    const watcher = new MutationObserver(read);
    watcher.observe(html, { attributes: true, attributeFilter: ["data-theme"] });
    return () => watcher.disconnect();
  }, []);
  return mode;
}

/** The panel only becomes glass on desktop-size windows (on phones there are no fibers behind it). */
const DESKTOP = "(min-width: 1024px)";

export function AuthGlass({ kind }: { kind: GlassKind }) {
  const mode = useMode();
  // Off until the page is running in the browser (the server can't check the graphics card).
  const [on, setOn] = useState(false);
  useEffect(() => {
    addGlassCss();
    const desktop = window.matchMedia(DESKTOP);
    const check = () => setOn(glassAllowed() && (kind !== "panel" || desktop.matches));
    check();
    // A window resized across the desktop size turns the panel glass on or off.
    desktop.addEventListener("change", check);
    return () => desktop.removeEventListener("change", check);
  }, [kind]);
  if (!on) return null;

  // key={mode}: a theme switch builds the glass fresh in the new colours.
  if (kind === "panel") {
    // live: repaints the fibers behind it every frame, so they flow through the glass.
    // swell/pull off: a panel stays still under the pointer (as the website's card does).
    return <GlassLayer key={mode} material="clear" live tint={TINT.panel[mode]} blur={3} swell={false} pull={false} optics={OPTICS.panel[mode]} />;
  }
  if (kind === "field") {
    // Frosted (blur) and still under the pointer, like the kit's own text field.
    return <GlassLayer key={mode} material="clear" tint={TINT.field[mode]} blur={3.5} swell={false} pull={false} optics={OPTICS.field[mode]} />;
  }
  // Buttons swell under the pointer and stretch a little when held and dragged.
  return <GlassLayer key={mode} material="clear" tint={TINT[kind][mode]} optics={OPTICS[kind][mode]} />;
}
