// 「あなたの予約」：この端末に覚えた、取り消しコードつきの予約（localStorage）。サーバーには送らない
// ・「この端末に覚える」にチェックがあるときだけ保存する（共用の端末で、ほかの人に取り消されないように）
// ・チェックを外したら全部消す。過去になった予約は、読むときに自動で消す
// ・localStorage が使えない環境でも、エラーにしない（保存しないだけ）
const KEY = "jujido.myBookings.v1";
export const MY_BOOKINGS_EVENT = "jujido:mybookings";

export type MyBooking = { code: string; start_at: string; end_at: string; room: string; people: number; deadline: string | null };
export const CODE_RE = /^[A-Za-z0-9_-]{20,200}$/;

function store(): Storage | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}
const valid = (b: unknown): b is MyBooking => {
  const x = b as MyBooking;
  return !!x && typeof x.code === "string" && CODE_RE.test(x.code) && typeof x.start_at === "string" && typeof x.end_at === "string"
    && !Number.isNaN(Date.parse(x.end_at)) && typeof x.room === "string" && Number.isInteger(x.people) && (x.deadline === null || typeof x.deadline === "string");
};
const notify = () => { try { window.dispatchEvent(new Event(MY_BOOKINGS_EVENT)); } catch { /* 無視 */ } };
const write = (xs: MyBooking[]) => { try { if (xs.length) store()?.setItem(KEY, JSON.stringify(xs)); else store()?.removeItem(KEY); } catch { /* 保存できない */ } };

/** 保存済みの、これからの予約（開始の早い順）。終わった予約・壊れたものは、ここで消す */
export function loadMyBookings(now = Date.now()): MyBooking[] {
  let all: MyBooking[] = [];
  try {
    const raw = store()?.getItem(KEY);
    const v = raw ? JSON.parse(raw) : [];
    all = Array.isArray(v) ? v.filter(valid) : [];
  } catch { all = []; }
  const keep = all.filter((b) => Date.parse(b.end_at) > now).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  if (keep.length !== all.length) write(keep);
  return keep;
}
export function addMyBooking(b: MyBooking): void {
  if (!valid(b)) return;
  write([...loadMyBookings().filter((x) => x.code !== b.code), b]);
  notify();
}
export function removeMyBooking(code: string): void {
  write(loadMyBookings().filter((x) => x.code !== code));
  notify();
}
export function clearMyBookings(): void {
  try { store()?.removeItem(KEY); } catch { /* 使えない */ }
  notify();
}
