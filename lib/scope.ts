// 定期レッスンの回の削除・台数の変更ダイアログの、日付の範囲の表示（画面に依存しない）
const md = (d: string, withYear: boolean) => (withYear ? `${Number(d.slice(0, 4))}/` : "") + `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/**
 * 日付の範囲：1日だけなら「12/22」、複数なら「12/22〜2/9」。
 * 今年（thisYear）の中だけなら年は付けない。今年でない年（来年など）にかかるときは、両端に年を付ける（例：「2027/1/5〜2027/12/14」）
 */
export function rangeText(first: string | null, last: string | null, thisYear: number): string {
  if (!first) return "";
  const y = Number(first.slice(0, 4)) !== thisYear || (!!last && Number(last.slice(0, 4)) !== thisYear);
  return !last || last === first ? md(first, y) : `${md(first, y)}〜${md(last, y)}`;
}
