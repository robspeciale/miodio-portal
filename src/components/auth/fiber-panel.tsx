"use client";
// The moving picture behind the brand panel on the sign-up page: the red
// fibers from the website's opening scene ("01 The Chaos"), drawn by the
// same 3D code the site uses (see fiber-scene.ts).
//
// The threads react to the cursor like the website's: run the mouse through
// them and they catch, bend and slip off like strands of hair.
//
// How it works: a <canvas> fills the panel. Once the page has loaded, we
// load the 3D drawing code (three.js is big, so it is only fetched here, not
// with the rest of the page), then redraw the fibers about 60 times a second.
//
// Kind to the visitor's computer:
//   * it only runs when the panel is showing (the panel is hidden on phones);
//   * it pauses while the tab is hidden;
//   * people who asked their device for less motion, and computers with no
//     real graphics card (where moving 3D would slow the whole page), get one
//     still frame.
import { useEffect, useRef } from "react";

export function FiberPanel() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0; // the id of the next scheduled redraw, so we can cancel it
    let cancelled = false; // set when the page closes before the code has loaded
    let cleanup = () => {};

    // Load the 3D code only now (a separate download).
    import("./fiber-scene").then(({ FiberScene }) => {
      if (cancelled) return;
      let scene: InstanceType<typeof FiberScene>;
      try {
        scene = new FiberScene(canvas);
      } catch {
        return; // no 3D graphics on this device: the plain navy panel stays
      }
      // Start a little way into the motion so the first frame already looks lively.
      const start = performance.now() - 12_000;

      // Match the drawing to the panel's size.
      const fit = () => scene.resize(canvas.clientWidth, canvas.clientHeight);
      fit();

      // The form side of the page (.auth-form-side) is a sheet of glass that
      // the scene draws itself (glass-edge.ts): tell it where that side starts
      // and which theme is showing. While it does, the page drops the form
      // side's plain see-through background (globals.css: data-fiber-glass).
      const html = document.documentElement;
      const syncPanel = () => {
        const form = document.querySelector<HTMLElement>(".auth-form-side");
        const light = html.getAttribute("data-theme") === "light";
        const color = getComputedStyle(html).getPropertyValue("--bg").trim() || (light ? "#f4f6fa" : "#040a1c");
        const edge = form ? form.getBoundingClientRect().left - canvas.getBoundingClientRect().left : null;
        scene.setPanel(edge, color, light);
      };
      syncPanel();
      html.setAttribute("data-fiber-glass", "");

      const loop = (now: number) => {
        scene.render((now - start) / 1000);
        frame = requestAnimationFrame(loop);
      };
      const play = () => {
        cancelAnimationFrame(frame);
        if (still || scene.software) scene.render(12); // one still frame
        else if (!document.hidden && canvas.clientWidth > 0) frame = requestAnimationFrame(loop);
      };
      play();

      // Pause while the tab is hidden; carry on when it comes back.
      document.addEventListener("visibilitychange", play);
      // When the panel changes size (or appears, as the window grows wide
      // enough to show it), resize the drawing and start or stop the motion.
      const watcher = new ResizeObserver(() => {
        fit();
        syncPanel();
        play();
      });
      watcher.observe(canvas);
      const formSide = document.querySelector(".auth-form-side");
      if (formSide) watcher.observe(formSide);
      // The theme switcher changes data-theme on <html>: recolour the glass.
      const themeWatcher = new MutationObserver(() => {
        syncPanel();
        play();
      });
      themeWatcher.observe(html, { attributes: true, attributeFilter: ["data-theme"] });

      // The cursor. The words on the panel sit on top of the canvas, so we
      // listen on the whole window and keep only positions over the canvas.
      const onMove = (ev: PointerEvent) => {
        const r = canvas.getBoundingClientRect();
        const x = ev.clientX - r.left;
        const y = ev.clientY - r.top;
        if (x >= 0 && y >= 0 && x <= r.width && y <= r.height) scene.setPointer(x, y);
        else scene.clearPointer();
      };
      const onLeave = () => scene.clearPointer(); // the mouse left the window, or the window lost focus
      window.addEventListener("pointermove", onMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
      window.addEventListener("blur", onLeave);

      cleanup = () => {
        cancelAnimationFrame(frame);
        watcher.disconnect();
        themeWatcher.disconnect();
        html.removeAttribute("data-fiber-glass");
        window.removeEventListener("pointermove", onMove);
        document.documentElement.removeEventListener("pointerleave", onLeave);
        window.removeEventListener("blur", onLeave);
        document.removeEventListener("visibilitychange", play);
        scene.dispose();
      };
    });

    return () => {
      cancelled = true;
      cleanup();
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-0 h-full w-full" />;
}
