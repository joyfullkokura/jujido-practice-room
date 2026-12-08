// 予約表の1つの部屋の行の中で、重なっている予約（定期レッスンの2件重なり）を、上下2段に分けて見せるための計算（画面に依存しない）
export type StackInfo = { lane: 0 | 1; ranges: [number, number][] };

/** 重なりのある予約ごとに、上の段（0）か下の段（1）か、と、ほかの予約と重なっている時間の範囲（分）。重なりのない予約は、結果に入らない */
export function stackItems(items: { id: number; start: number; end: number }[]): Map<number, StackInfo> {
  const sorted = [...items].sort((a, b) => a.start - b.start || a.id - b.id);
  const laneEnd: number[] = [];
  const lane = new Map<number, number>();
  for (const it of sorted) {
    let k = laneEnd.findIndex((e) => e <= it.start);
    if (k < 0) { k = laneEnd.length; laneEnd.push(it.end); } else laneEnd[k] = it.end;
    lane.set(it.id, k);
  }
  const out = new Map<number, StackInfo>();
  for (const it of items) {
    const rs = items.filter((o) => o.id !== it.id && o.start < it.end && it.start < o.end)
      .map((o): [number, number] => [Math.max(it.start, o.start), Math.min(it.end, o.end)]).sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const r of rs) { const last = merged.at(-1); if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([...r]); }
    if (merged.length) out.set(it.id, { lane: (lane.get(it.id) ?? 0) % 2 === 0 ? 0 : 1, ranges: merged });
  }
  return out;
}

/**
 * 予約の形を、重なっている時間だけ半分の高さ（上の段は上半分・下の段は下半分）にする clip-path。
 * w, h は、予約ブロックの幅・高さ（px）。ranges は、ブロックの左端からの範囲（px）
 */
export function stackClip(lane: 0 | 1, ranges: [number, number][], w: number, h: number): string {
  const half = h / 2, gap = 1;   // 上下の段のあいだに、2px のすき間（上の段は half-1 まで、下の段は half+1 から）
  const rs = ranges.map(([a, b]): [number, number] => [Math.max(0, Math.min(w, a)), Math.max(0, Math.min(w, b))]).filter(([a, b]) => b > a);
  const f = (n: number) => `${Math.round(n * 100) / 100}px`;
  const pts: [number, number][] = [];
  if (lane === 0) {
    // 上の段：上の辺はそのまま、下の辺が、重なっている時間だけ半分の高さ
    pts.push([0, 0], [w, 0]);
    const bottom: [number, number][] = [[0, h]];
    for (const [a, b] of rs) bottom.push([a, h], [a, half - gap], [b, half - gap], [b, h]);
    bottom.push([w, h]);
    pts.push(...bottom.reverse());
  } else {
    // 下の段：下の辺はそのまま、上の辺が、重なっている時間だけ半分の高さ
    pts.push([0, 0]);
    for (const [a, b] of rs) pts.push([a, 0], [a, half + gap], [b, half + gap], [b, 0]);
    pts.push([w, 0], [w, h], [0, h]);
  }
  return `polygon(${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join(", ")})`;
}
