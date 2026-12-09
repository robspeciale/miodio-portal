"use client";
// The moving picture behind the brand panel on the sign-up page: soft blue
// fibers that drift in slow waves, with small points of light traveling
// along them (the same idea as the website's fibers, drawn much more simply
// so the page stays fast).
//
// How it works: a <canvas> is redrawn about 60 times a second. Each fiber is
// a wavy line across the panel; its height at each point comes from two sine
// waves that slowly shift over time. Drawing with "lighter" blending makes
// overlapping fibers glow brighter, like light.
//
// Kind to the visitor's computer: it stops when the tab is hidden, and draws
// one still frame for people who asked their device for less motion.
import { useEffect, useRef } from "react";

// One fiber's fixed settings, picked at random once.
type Fiber = { y: number; amp: number; freq: number; speed: number; phase: number; width: number; alpha: number; pulse: number };

const FIBER_COUNT = 46;
// The line the fibers gather toward, as a share of the panel's height.
const CENTER = 0.29;

function makeFibers(): Fiber[] {
  return Array.from({ length: FIBER_COUNT }, (_, i) => {
    const bright = i % 9 === 0; // a few brighter "hero" strands
    return {
      y: 0.06 + Math.random() * 0.46, // resting height, as a share of the panel (upper half: the text sits below)
      amp: 0.03 + Math.random() * 0.09, // how tall the waves are
      freq: 0.8 + Math.random() * 1.6, // how many waves across the panel
      speed: 0.04 + Math.random() * 0.08, // how fast the waves move
      phase: Math.random() * Math.PI * 2, // where each fiber starts
      width: bright ? 1.4 : 0.8,
      alpha: bright ? 0.55 : 0.12 + Math.random() * 0.14,
      pulse: Math.random(), // where its traveling light starts
    };
  });
}

export function FiberPanel() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const fibers = makeFibers();
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let width = 0;
    let height = 0;

    // Match the canvas to its box on screen, sharp on high-density screens.
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    // The fiber's height (in pixels) at a point x, at time t (seconds).
    const yAt = (f: Fiber, x: number, t: number) => {
      const u = x / width;
      const wave = Math.sin(u * f.freq * Math.PI * 2 + f.phase + t * f.speed * 6)
        + 0.45 * Math.sin(u * f.freq * 3.1 + f.phase * 1.7 - t * f.speed * 4);
      // The fibers gather toward the middle on the right side, like threads
      // pulled into one line (the MioDio mark).
      const gather = 1 - 0.55 * u * u;
      return height * (CENTER + (f.y - CENTER) * gather + f.amp * wave * gather);
    };

    const draw = (time: number) => {
      const t = time / 1000;
      ctx.clearRect(0, 0, width, height);
      ctx.globalCompositeOperation = "lighter";
      for (const f of fibers) {
        // The fiber itself: a thin blue line.
        ctx.beginPath();
        for (let x = 0; x <= width; x += 8) {
          const y = yAt(f, x, t);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = `rgba(84, 168, 255, ${f.alpha})`;
        ctx.lineWidth = f.width;
        ctx.stroke();

        // Its traveling light: a short bright streak moving left to right.
        const head = ((f.pulse + t * f.speed * 0.9) % 1.2) * width;
        const grad = ctx.createLinearGradient(head - 120, 0, head, 0);
        grad.addColorStop(0, "rgba(124, 196, 255, 0)");
        grad.addColorStop(1, `rgba(190, 228, 255, ${Math.min(0.9, f.alpha * 2.2)})`);
        ctx.beginPath();
        for (let x = Math.max(0, head - 120); x <= Math.min(width, head); x += 6) {
          const y = yAt(f, x, t);
          if (x <= Math.max(0, head - 120)) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = grad;
        ctx.lineWidth = f.width + 0.8;
        ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";
    };

    const loop = (time: number) => {
      draw(time);
      frame = requestAnimationFrame(loop);
    };

    resize();
    window.addEventListener("resize", resize);
    if (still) draw(12_000);
    else frame = requestAnimationFrame(loop);

    // Pause while the tab is hidden; carry on when it comes back.
    const onVisibility = () => {
      cancelAnimationFrame(frame);
      if (!document.hidden && !still) frame = requestAnimationFrame(loop);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-0 h-full w-full" />;
}
