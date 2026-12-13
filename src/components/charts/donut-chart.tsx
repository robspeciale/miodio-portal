"use client";

// A donut chart: how one total splits into parts (AI cost per model, value
// per automation). A ring of evenly spaced segments with the total in the
// middle, and a legend beside it. Pointing at a segment or its legend row
// thickens that segment, dims the rest and shows its amount in the middle.
//
// Replaces the first version, which was adapted from Panelo UI's "Rounded
// Pie"; Rob found that one hard to read (2026-12-13). The ring is drawn
// from plain arcs, so even a 1% share stays a neat sliver on the ring.
//
// Nothing here uses style="..." in the server HTML (our Content Security
// Policy blocks it); colours come from classes, shapes from SVG attributes.
import { useState } from "react";

export type DonutSlice = {
  label: string;
  // The size of the segment. Only the shares matter, so any unit works.
  value: number;
  // The amount shown in the legend and the middle, already formatted ("$12.40").
  display: string;
};

type Props = {
  slices: DonutSlice[];
  // Read out by screen readers.
  label: string;
  // The whole amount, already formatted, shown in the middle of the ring.
  total: string;
  // The small word under the total ("Total").
  totalLabel: string;
  testId?: string;
};

const SIZE = 200;
const C = SIZE / 2; // centre
const OUTER = 96; // outer edge of the ring
const INNER = 70; // inner edge of the ring
const LIFT = 4; // how much thicker the pointed-at segment gets
const GAP = 0.035; // space between segments, in radians (about 2 degrees)
const MIN = 0.012; // the thinnest a segment is drawn, so 1% still shows

// Segment colours, biggest share first. Fill and the legend chip share a
// colour. Written out in full so Tailwind finds them.
const COLOURS = [
  { fill: "fill-blue", chip: "bg-blue" },
  { fill: "fill-ice", chip: "bg-ice" },
  { fill: "fill-[color-mix(in_oklab,var(--blue)_45%,var(--bg))]", chip: "bg-[color-mix(in_oklab,var(--blue)_45%,var(--bg))]" },
  { fill: "fill-[color-mix(in_oklab,var(--ice)_45%,var(--bg))]", chip: "bg-[color-mix(in_oklab,var(--ice)_45%,var(--bg))]" },
  { fill: "fill-ink-3", chip: "bg-ink-3" },
];

// Polar to x/y, with 0 at twelve o'clock going clockwise.
const at = (angle: number, radius: number) => [C + radius * Math.sin(angle), C - radius * Math.cos(angle)] as const;
const pt = (p: readonly [number, number]) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;

// One ring segment from angle start to end, between two radii. Exported for
// the tests, which check every shape stays on the ring.
export function segment(start: number, end: number, inner = INNER, outer = OUTER): string {
  // A full ring (one part only) is two half rings, since one arc can't close on itself.
  if (end - start >= 2 * Math.PI - 1e-6) {
    return [segment(0, Math.PI, inner, outer), segment(Math.PI, 2 * Math.PI, inner, outer)].join(" ");
  }
  const large = end - start > Math.PI ? 1 : 0;
  return [
    `M${pt(at(start, outer))}`,
    `A${outer},${outer} 0 ${large} 1 ${pt(at(end, outer))}`,
    `L${pt(at(end, inner))}`,
    `A${inner},${inner} 0 ${large} 0 ${pt(at(start, inner))}`,
    "Z",
  ].join(" ");
}

export function DonutChart({ slices, label, total, totalLabel, testId }: Props) {
  // The segment being pointed at; null = none.
  const [active, setActive] = useState<number | null>(null);
  // Zero and negative parts can't be drawn.
  const data = slices.filter((s) => s.value > 0).sort((a, b) => b.value - a.value);
  const sum = data.reduce((acc, d) => acc + d.value, 0);
  if (data.length === 0 || sum <= 0) return null;

  // Each segment's angles: its share of the circle minus the gap, never
  // thinner than MIN. Biggest first, starting at twelve o'clock.
  const gap = data.length > 1 ? GAP : 0;
  const starts = data.map((_, i) => data.slice(0, i).reduce((acc, d) => acc + d.value, 0) / sum);
  const drawn = data.map((d, i) => {
    const share = d.value / sum;
    const start = starts[i] * 2 * Math.PI + gap / 2;
    const end = start + Math.max(MIN, share * 2 * Math.PI - gap);
    return { ...d, i, start, end, pct: Math.round(share * 100), colour: COLOURS[Math.min(i, COLOURS.length - 1)] };
  });
  const shown = active === null ? null : drawn[active];

  return (
    // @container: the legend goes beside the ring only when the box it sits
    // in (not the whole screen) is wide enough, so it never spills out.
    <div className="@container" data-testid={testId}>
      <div className="flex flex-col items-center gap-6 @md:flex-row @md:gap-8">
        <div className="relative w-full max-w-[200px] shrink-0">
          <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" className="block w-full"
            aria-label={`${label}: ${drawn.map((s) => `${s.label} ${s.pct}%`).join(", ")}`}
            onPointerLeave={() => setActive(null)}>
            {drawn.map((s) => (
              <path key={s.label} onPointerEnter={() => setActive(s.i)}
                d={active === s.i ? segment(s.start, s.end, INNER - LIFT, OUTER + LIFT) : segment(s.start, s.end)}
                className={`${s.colour.fill} transition-opacity duration-200 motion-reduce:transition-none ${active === null || active === s.i ? "opacity-100" : "opacity-35"}`} />
            ))}
          </svg>
          {/* The middle: the total, or the pointed-at part's amount and share. */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="font-display text-lg font-semibold tabular-nums">{shown ? shown.display : total}</span>
            <span className="mt-0.5 max-w-[7.5rem] truncate text-[11px] text-ink-3">{shown ? shown.label : totalLabel}</span>
            {shown && <span className="font-mono text-[11px] text-ink-2">{shown.pct}%</span>}
          </div>
        </div>

        {/* The legend, biggest first. Each row also highlights its segment. */}
        <ul className="grid w-full max-w-[360px] gap-0.5 @md:flex-1">
          {drawn.map((s) => (
            <li key={s.label}>
              <button type="button"
                onPointerEnter={() => setActive(s.i)} onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(s.i)} onBlur={() => setActive(null)}
                className={`flex h-9 w-full cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue ${active === s.i ? "bg-surface-2" : "hover:bg-surface-2/60"}`}>
                <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${s.colour.chip}`} />
                <span className="flex-1 truncate text-start text-ink-2">{s.label}</span>
                <span className="font-mono text-[12px] tabular-nums text-ink-2">{s.display}</span>
                <span className="w-9 text-right font-mono text-[12px] font-medium tabular-nums">{s.pct}%</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
