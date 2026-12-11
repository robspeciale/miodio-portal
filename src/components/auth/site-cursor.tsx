"use client";
// COPIED from the website (miodio-llc, components/experience/Cursor.tsx,
// December 11, 2026) so the sign-in and sign-up pages use the same mouse
// pointer as the site (Rob, December 11, 2026). One portal addition:
//   * the portal also has a light theme, where the site's pale glow would
//     vanish on white, so there the tail is drawn in solid blue (the dot and
//     ring get light-theme colors in globals.css);
// Everything else is the site's code and comments, unchanged.
/**
 * Cursor.tsx — the custom mouse pointer
 * -------------------------------------
 * Replaces the normal arrow (on computers with a mouse; phones keep their own touch behaviour).
 *   - a bright core dot that sits exactly where the mouse is (no delay)
 *   - a thin "lens" ring around it, like the filter discs in the 3D world, with a slowly turning arc
 *   - a glowing comet tail that trails behind the dot as you move
 *   - on click, the ring squeezes and a ripple of light rings out
 *   - over anything clickable, the ring opens up wider so you know you can click
 * Visitors who prefer reduced motion get the dot and ring without the tail or ripple.
 */
import { useEffect, useRef } from "react";

/** How long (milliseconds) a point stays in the tail before fading away. */
const TAIL_MS = 260;

export function SiteCursor() {
  const dotRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    // Only on devices with a real mouse or trackpad.
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dot = dotRef.current!;
    const ring = ringRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    document.documentElement.classList.add("custom-cursor");

    // The tail: recent mouse positions with the time we saw them.
    const pts: { x: number; y: number; t: number }[] = [];
    let raf = 0;
    let dpr = 1;

    const size = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = window.innerWidth * dpr;
      canvas.height = window.innerHeight * dpr;
    };
    size();

    /**
     * Draw the tail as ONE smooth, tapered ribbon of light (no separate segments, so no joints or beads).
     * 1) Round off the corners between mouse samples (Chaikin smoothing: cuts each corner twice).
     * 2) Build a ribbon around that curve: thin and faded at the tail, full width at the head.
     * 3) Fill it twice: a soft blue glow, then a thin bright core on top.
     */
    const draw = () => {
      raf = 0;
      const now = performance.now();
      while (pts.length && now - pts[0].t > TAIL_MS) pts.shift();
      // Wipe the whole canvas, measured in its own raw pixels (no scaling). If the wipe were scaled, a page
      // zoomed out below 100% (scale under 1) would miss the right and bottom edges, and old trails would stay there.
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); // ...then draw in page pixels
      if (pts.length > 2) {
        // 1) Smooth curve (two rounds of corner cutting; the head stays exactly at the pointer).
        let c = pts.map((p) => ({ ...p }));
        for (let r = 0; r < 2; r++) {
          const out = [c[0]];
          for (let i = 0; i < c.length - 1; i++) {
            const a = c[i], b = c[i + 1];
            out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25, t: a.t * 0.75 + b.t * 0.25 });
            out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75, t: a.t * 0.25 + b.t * 0.75 });
          }
          out.push(c[c.length - 1]);
          c = out;
        }
        const n = c.length;
        // 2) The ribbon's two edges. Width tapers toward the tail and shrinks as the tail ages.
        const ribbon = (maxW: number) => {
          const left: [number, number][] = [];
          const right: [number, number][] = [];
          for (let i = 0; i < n; i++) {
            const a = c[Math.max(0, i - 1)], b = c[Math.min(n - 1, i + 1)];
            let tx = b.x - a.x, ty = b.y - a.y;
            const len = Math.hypot(tx, ty) || 1;
            tx /= len;
            ty /= len;
            const life = Math.max(0, 1 - (now - c[i].t) / TAIL_MS);
            const w = (maxW * Math.pow(i / (n - 1), 0.8) * (0.35 + 0.65 * life)) / 2;
            left.push([c[i].x - ty * w, c[i].y + tx * w]);
            right.push([c[i].x + ty * w, c[i].y - tx * w]);
          }
          ctx.beginPath();
          ctx.moveTo(left[0][0], left[0][1]);
          for (const [x, y] of left) ctx.lineTo(x, y);
          for (let i = n - 1; i >= 0; i--) ctx.lineTo(right[i][0], right[i][1]);
          ctx.closePath();
        };
        // Brightness fades from nothing at the tail to full at the head.
        const head = c[n - 1], tail = c[0];
        const fade = (rgb: string, aHead: number) => {
          const g = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
          g.addColorStop(0, `rgba(${rgb}, 0)`);
          g.addColorStop(1, `rgba(${rgb}, ${aHead})`);
          return g;
        };
        // (Portal) In the light theme, glowing light would vanish on the white page: draw in solid blue instead.
        const light = document.documentElement.getAttribute("data-theme") === "light";
        ctx.globalCompositeOperation = light ? "source-over" : "lighter";
        // 3a) Soft glow.
        ctx.shadowColor = "rgba(10, 132, 255, 0.9)";
        ctx.shadowBlur = light ? 8 : 12;
        ribbon(7);
        ctx.fillStyle = fade("10, 132, 255", light ? 0.22 : 0.35);
        ctx.fill();
        ctx.shadowBlur = 0;
        // 3b) Bright core.
        ribbon(2.2);
        ctx.fillStyle = light ? fade("10, 132, 255", 0.85) : fade("205, 232, 255", 0.9);
        ctx.fill();
      }
      if (pts.length) raf = requestAnimationFrame(draw); // keep fading until the tail is gone
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
      // The dot and ring are placed directly (no React re-render), so they never lag behind.
      const t = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
      dot.style.transform = t;
      ring.style.transform = t;
      dot.style.opacity = ring.style.opacity = "1";
      // Is the mouse over something clickable? Then open the ring up.
      const el = e.target instanceof Element ? e.target : null;
      // (Resting on a task icon riding the threads is handled in CSS: the engine marks the body "task-hover".)
      ring.classList.toggle("hover", !!el?.closest("a, button, input, textarea, select, label, [role='button'], [role='radio'], .task"));
      if (!reduced) {
        // Every position the mouse reported since the last event (browsers bundle them), for a smoother tail.
        const all = e.getCoalescedEvents?.() ?? [];
        const now = performance.now();
        for (const ev of all.length ? all : [e]) {
          const last = pts[pts.length - 1];
          if (last && Math.hypot(ev.clientX - last.x, ev.clientY - last.y) < 1) continue; // skip repeats
          pts.push({ x: ev.clientX, y: ev.clientY, t: now });
        }
        if (!raf) raf = requestAnimationFrame(draw);
      }
    };

    /** Click: squeeze the ring and send out a ripple of light. */
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
      ring.classList.add("press");
      if (reduced) return;
      const r = document.createElement("div");
      r.className = "cursor-ripple";
      r.style.left = `${e.clientX}px`;
      r.style.top = `${e.clientY}px`;
      document.body.appendChild(r);
      r.addEventListener("animationend", () => r.remove());
    };
    const onUp = () => ring.classList.remove("press");
    // Hide when the mouse leaves the window.
    const onLeave = () => {
      dot.style.opacity = ring.style.opacity = "0";
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    window.addEventListener("resize", size);
    return () => {
      document.documentElement.classList.remove("custom-cursor");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("resize", size);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <>
      <canvas ref={canvasRef} className="cursor-tail" aria-hidden="true" />
      <div ref={ringRef} className="cursor-ring" aria-hidden="true"><i /></div>
      <div ref={dotRef} className="cursor-dot" aria-hidden="true" />
    </>
  );
}
