"use client";

// A <span> whose width, height or left edge is a percentage worked out on
// the server (bar charts, meters, marks on a meter).
//
// Why this exists: the portal's Content Security Policy (src/lib/csp.ts)
// blocks style="..." attributes in the HTML the server sends, so a bar
// written as <span style="width:40%"> arrives with no width at all and
// looks empty. Setting the size from JavaScript after the page loads
// (element.style.width = ...) is allowed, so this component does that.
import { useEffect, useRef } from "react";

type Props = {
  // 0 to 100. Values outside that range are clamped.
  percent: number;
  // Which CSS property the percentage sets.
  prop?: "width" | "height" | "left";
  className?: string;
};

export function CssSize({ percent, prop = "width", className }: Props) {
  const ref = useRef<HTMLSpanElement>(null);

  // Runs in the browser after the span is on the page, and again whenever
  // the percentage changes.
  useEffect(() => {
    const el = ref.current;
    if (el) el.style[prop] = `${Math.min(100, Math.max(0, percent))}%`;
  }, [percent, prop]);

  return <span ref={ref} aria-hidden="true" className={className} />;
}
