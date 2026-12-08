// 予約の重なりのルール（DB の reservations_overlap・reservations_no_overlap_open と同じ）。画面の事前の目安に使う（最終の判定は DB）
//   ・定期レッスンの回（lesson_id がある予約）どうしは、同じ部屋で、同時に2件まで重なってよい（どの時刻でも、重なる件数が2を超えない）
//   ・定期レッスンと、それ以外（一般貸出・単発・メンテナンスなど）の重なりは、禁止。それ以外どうしの重なりも、禁止
export type Occ = { id: number; room_id: number; start: number; end: number; lesson: boolean };

const lap = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

/** いまの予約 me が、置けない理由になる、重なっている予約（なければ空）。others には、有効な予約（キャンセル・開放・削除を除く）を渡す */
export function blockersOf(me: Occ, others: Occ[]): Occ[] {
  const ov = others.filter((o) => o.id !== me.id && o.room_id === me.room_id && lap(o, me));
  if (!me.lesson) return ov;                                   // 定期レッスン以外：何とも重ならない
  const plain = ov.filter((o) => !o.lesson);
  if (plain.length) return plain;                              // 定期レッスン：定期レッスン以外とは重ならない
  const ls = ov.filter((o) => o.lesson);                       // 定期レッスンどうし：重なる2件が、さらに互いに重なっていれば、3件目
  for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) if (lap(ls[i], ls[j])) return [ls[i], ls[j]];
  return [];
}
