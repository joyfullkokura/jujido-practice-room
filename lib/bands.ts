// 一般の予約画面の「○△×」の帯（画面に依存しない純粋な関数）
//   ○ 空き（薄い緑）／ △ 部屋は空きだが、駐車場が利用できない時間帯（薄い黄）／ × 予約できない（グレー：予約済み・予約不可・営業時間外・過ぎた時間・定期レッスンの前後の余白）
import type { Span } from "./timeline";

export type BandKind = "free" | "warn" | "x";
export type Band = Span & { kind: BandKind };

const merge = (xs: Span[]): Span[] => {
  const out: Span[] = [];
  for (const s of [...xs].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
};

/**
 * 1つの部屋の、open〜close の帯。blocked は予約できない時間帯すべて、parking は駐車場が利用できない時間帯。
 * 隣り合う同じ種類の帯は1つにまとめる（記号は、連続した帯ごとに1つ）
 */
export function bandsOf(blocked: Span[], parking: Span[], open: number, close: number): Band[] {
  // 余白が5分などのとき、15分のマスの途中で帯が切れないよう、予約できない時間・駐車場なしの時間は、15分のマスに外側へ広げる（選べるマスと帯を合わせる）
  const clip = (s: Span): Span | null => {
    const a = Math.max(Math.floor(s.start / 15) * 15, open), b = Math.min(Math.ceil(s.end / 15) * 15, close);
    return b > a ? { start: a, end: b } : null;
  };
  const xs = merge(blocked.map(clip).filter((s): s is Span => !!s));
  const ps = merge(parking.map(clip).filter((s): s is Span => !!s));
  const out: Band[] = [];
  const push = (start: number, end: number, kind: BandKind) => {
    if (end <= start) return;
    const last = out.at(-1);
    if (last && last.kind === kind && last.end === start) last.end = end;
    else out.push({ start, end, kind });
  };
  let at = open;
  const free = (a: number, b: number) => {   // [a,b) の空きを、駐車場の帯で ○ と △ に分ける
    let c = a;
    for (const p of ps) {
      if (p.end <= c || p.start >= b) continue;
      push(c, Math.max(c, p.start), "free");
      const s = Math.max(c, p.start), e = Math.min(b, p.end);
      push(s, e, "warn");
      c = e;
    }
    push(c, b, "free");
  };
  for (const x of xs) { free(at, x.start); push(x.start, x.end, "x"); at = x.end; }
  free(at, close);
  return out;
}
