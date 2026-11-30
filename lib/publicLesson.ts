// 一般の予約画面に出す、定期レッスンまわりの情報（余白の帯・駐車場の案内）。画面に依存しない純粋な関数
// 中身（名前・講師・台数）は DB の public_lesson_info が返さないので、ここでも扱わない
import { fromISO } from "./date";

export type LessonInfoRow = { kind: "buffer" | "parking_busy"; room_id: number | null; start_at: string; end_at: string };
export type Span = { start: number; end: number };

/** 駐車場の案内（店長の文言のとおり） */
export const PARKING_BUSY_MSG = "駐車場は混雑している可能性が高いため利用できません。";
export const PARKING_LINE_MSG = "駐車場は定期レッスンが優先となりますので事前にLINEでお問い合わせください。";

/** ISO の範囲を、その日の [開始分, 終了分] に切る（その日にかからなければ null） */
function clip(startISO: string, endISO: string, date: string): Span | null {
  const s = fromISO(startISO), e = fromISO(endISO);
  const a = s.date < date ? 0 : s.date === date ? s.min : null;
  const b = e.date > date ? 24 * 60 : e.date === date ? e.min : null;
  return a == null || b == null || b <= a ? null : { start: a, end: b };
}

/** その部屋・その日の、定期レッスンの前後の余白（選べない時間帯） */
export function bufferSpans(rows: LessonInfoRow[] | null, roomId: number, date: string): Span[] {
  if (!rows) return [];
  return rows.filter((r) => r.kind === "buffer" && r.room_id === roomId)
    .map((r) => clip(r.start_at, r.end_at, date)).filter((x): x is Span => !!x);
}

/** その日の、駐車場が利用できない時間帯（隣り合う区間は1つにまとめる） */
export function parkingBusySpans(rows: LessonInfoRow[] | null, date: string): Span[] {
  if (!rows) return [];
  const spans = rows.filter((r) => r.kind === "parking_busy")
    .map((r) => clip(r.start_at, r.end_at, date)).filter((x): x is Span => !!x)
    .sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/** 選んだ時間が、駐車場の利用できない時間帯にかかるか */
export const touchesBusy = (spans: Span[], start: number, end: number) => spans.some((s) => s.start < end && start < s.end);
