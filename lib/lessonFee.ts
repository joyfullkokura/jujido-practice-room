// 定期レッスンの会場費：月謝に対する「%」と「金額」の連動計算（画面に依存しない純粋な関数。DB の create_lesson と同じ丸め）
export type Fee = { fee: number | null; rate: number | null; venue: number | null; last: "rate" | "venue" | null };
export const emptyFee: Fee = { fee: null, rate: null, venue: null, last: null };

const venueOf = (fee: number, rate: number) => Math.round((fee * rate) / 100);
const rateOf = (fee: number, venue: number) => (fee > 0 ? Math.round((venue * 10000) / fee) / 100 : null);

/** 月謝を変えたとき：最後に入力した側（%か金額）を保ち、もう一方を計算し直す */
export function setMonthly(s: Fee, fee: number | null): Fee {
  if (fee == null) return { ...s, fee: null };
  if (s.last === "venue" && s.venue != null) return { ...s, fee, rate: rateOf(fee, s.venue) };
  if (s.rate != null) return { ...s, fee, venue: venueOf(fee, s.rate) };
  return { ...s, fee };
}
/** 会場費の%を入れたとき：金額を自動計算 */
export function setRate(s: Fee, rate: number | null): Fee {
  if (rate == null) return { ...s, rate: null, venue: null, last: "rate" };
  return { ...s, rate, venue: s.fee != null ? venueOf(s.fee, rate) : null, last: "rate" };
}
/** 会場費の金額を入れたとき：%を自動計算 */
export function setVenue(s: Fee, venue: number | null): Fee {
  if (venue == null) return { ...s, venue: null, rate: null, last: "venue" };
  return { ...s, venue, rate: s.fee != null ? rateOf(s.fee, venue) : null, last: "venue" };
}
/** 月謝から会場費を引いた、講師の手取り（目安） */
export const teacherShare = (s: Fee) => (s.fee != null && s.venue != null ? s.fee - s.venue : null);
