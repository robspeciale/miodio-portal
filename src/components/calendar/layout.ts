// Puts things that overlap in time side by side, like Google Calendar does.
export type Block = { id: string; from: number; to: number };
export type Placed = { lane: number; lanes: number }; // lane 0 of 2 = the left half

export function sideBySide(blocks: Block[]): Map<string, Placed> {
  const out = new Map<string, Placed>();
  let group: { id: string; lane: number }[] = [];
  let ends: number[] = []; // when each lane is free again
  const close = () => {
    for (const g of group) out.set(g.id, { lane: g.lane, lanes: ends.length });
    group = []; ends = [];
  };
  for (const b of [...blocks].sort((a, z) => a.from - z.from || z.to - a.to)) {
    if (ends.length && ends.every((e) => e <= b.from)) close(); // nothing runs on: a new group
    let lane = ends.findIndex((e) => e <= b.from);
    if (lane < 0) lane = ends.length;
    ends[lane] = b.to;
    group.push({ id: b.id, lane });
  }
  close();
  return out;
}
