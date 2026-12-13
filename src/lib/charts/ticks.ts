// Gridline values for a chart's scale: three or four round steps (1, 2, 5,
// 10, 20, 50 ... of whatever unit) that cover the biggest value. Used by
// every line chart in the portal (hours, dollars).
export function niceTicks(max: number): number[] {
  if (!(max > 0)) return [1];
  const steps = [1, 2, 5];
  let step = 1;
  for (let mag = 1; ; mag *= 10) {
    const found = steps.map((x) => x * mag).find((x) => max / x <= 4);
    if (found) { step = found; break; }
  }
  const out: number[] = [];
  for (let v = step; v < max + step; v += step) out.push(v);
  return out;
}
