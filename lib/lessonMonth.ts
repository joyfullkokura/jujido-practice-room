// 定期レッスンの月末の確定：月ごとの回の整理と「チェックの外し忘れ」の判定（画面に依存しない純粋な関数）
import { describe, type LessonRow, type ReservationRow } from "./admin";
import type { Status } from "./booking";

/** 来月分の確定を促し始める日の既定値（毎月この日から。設定 shop_settings.lesson_warn_from_day で変えられる） */
export const WARN_FROM_DAY = 20;

export type Session = { id: number; date: string; start: number; end: number; status: Status; moved: boolean; roomId: number; row: ReservationRow };
const LIVE: Status[] = ["tentative", "confirmed", "released", "used"];

/** その定期レッスンのその月の回（日付順。削除・キャンセルしたものは除く。開放した回は含む） */
export function sessionsOf(rows: ReservationRow[], lessonId: number, month: string): Session[] {
  return rows
    .filter((r) => r.lesson_id === lessonId && !r.deleted_at && LIVE.includes(r.status))
    .map((r) => { const d = describe(r); return { id: r.id, date: d.date, start: d.start, end: d.end, status: r.status, moved: !!r.moved_from, roomId: r.room_id, row: r }; })
    .filter((s) => s.date.startsWith(month))
    .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
}

/** ✅を付け外しできる回：今日以降で、臨時変更でも利用済みでもない回 */
export const editable = (s: Session, today: string) =>
  !s.moved && s.date >= today && (s.status === "tentative" || s.status === "confirmed" || s.status === "released");

/** ✅の数（開放していない回の数。臨時変更した回・利用済みも含む） */
export const countOf = (ss: Session[]) => ss.filter((s) => s.status !== "released").length;

/** まだ確定していない（仮押さえが残っている）か */
export const unconfirmed = (ss: Session[]) => ss.some((s) => s.status === "tentative" && !s.moved);

export type Attention = { lessonId: number; month: string; count: number; plan: number };

/** 「チェックの外し忘れ」：今月（と、毎月 warnFromDay 日（既定20日）からは来月）で、未確定のまま、回数がプランと合わない定期レッスン */
export function attention(lessons: LessonRow[], rows: ReservationRow[], today: string, warnFromDay: number = WARN_FROM_DAY): Attention[] {
  const month = today.slice(0, 7);
  const months = [month];
  if (Number(today.slice(8, 10)) >= warnFromDay) months.push(shift(month, 1));
  const out: Attention[] = [];
  for (const l of lessons) {
    if (!l.plan_count) continue;
    for (const m of months) {
      const ss = sessionsOf(rows, l.id, m);
      if (ss.length && unconfirmed(ss) && countOf(ss) !== l.plan_count) out.push({ lessonId: l.id, month: m, count: countOf(ss), plan: l.plan_count });
    }
  }
  return out;
}

/** 月（YYYY-MM）の前後 */
export function shift(month: string, n: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
export const monthLabel = (m: string) => `${Number(m.slice(5))}月`;
