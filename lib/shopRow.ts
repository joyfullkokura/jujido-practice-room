// 管理画面の予約表の一番上「一般来店」の行：来店予定・不在・駐車場の状況。画面に依存しない純粋な関数（テストからも使う）
// 一般の予約画面には一切出さない（DB でも管理者だけが読める）
import { supabase } from "@/lib/supabase";
import { addDays, fromISO, toISO } from "@/lib/date";

export const PURPOSES = { repair: "修理の相談", browse: "楽器を見たい", trial: "試奏したい", other: "その他" } as const;
export type Purpose = keyof typeof PURPOSES;

export type VisitRow = {
  id: number; visit_at: string; name: string; contact: string | null; purpose: Purpose; cars: number;
  stay_minutes: number | null; note: string | null; staff: string | null;
};
export type AbsenceRow = { id: number; staff_name: string; start_at: string; end_at: string; reason: string | null };

const VISIT_COLS = "id, visit_at, name, contact, purpose, cars, stay_minutes, note, staff";
const ABSENCE_COLS = "id, staff_name, start_at, end_at, reason";

/** その日の来店予定・不在（migration 017 の前など、読めないときは null＝「一般来店」の行ごと出さない） */
export async function fetchShopDay(date: string): Promise<{ visits: VisitRow[]; absences: AbsenceRow[] } | null> {
  const from = toISO(date, 0), to = toISO(addDays(date, 1), 0);
  const [v, a] = await Promise.all([
    supabase.from("visits").select(VISIT_COLS).is("deleted_at", null).gte("visit_at", from).lt("visit_at", to).order("visit_at").order("id").returns<VisitRow[]>(),
    supabase.from("absences").select(ABSENCE_COLS).is("deleted_at", null).lt("start_at", to).gt("end_at", from).order("start_at").returns<AbsenceRow[]>(),
  ]);
  if (v.error || a.error) return null;
  return { visits: v.data ?? [], absences: a.data ?? [] };
}

export type Span = { start: number; end: number };
export type Run = { start: number; end: number; lesson: number; visit: number };
export const DEFAULT_STAY = 60;   // 在店時間を入れていない来店予定の車は、来店時刻から60分いるものとして目安に数える
export const NEAR = 1;            // 上限まであと NEAR 台以内（上限が9台なら8台以上）を「近い」として強調する

/** 定期レッスンの回（前後の余白を含めた時間と台数）と来店予定の車から、5分ごとの台数を求め、同じ台数の続きを1つにまとめる */
export function parkingRuns(lessons: { start: number; end: number; cars: number }[], visits: { at: number; stay: number | null; cars: number }[]): Run[] {
  const G = 5, n = (24 * 60) / G, L = Array(n).fill(0), V = Array(n).fill(0);   // 5分ごと（定期レッスンの時刻・余白5分に合わせる）
  const add = (arr: number[], s: number, e: number, cars: number) => {
    for (let i = Math.max(0, Math.floor(s / G)); i < Math.min(n, Math.ceil(e / G)); i++) arr[i] += cars;
  };
  for (const l of lessons) add(L, l.start, l.end, l.cars);
  for (const v of visits) if (v.cars > 0) add(V, v.at, v.at + (v.stay ?? DEFAULT_STAY), v.cars);
  const out: Run[] = [];
  for (let i = 0; i < n; i++) {
    if (L[i] + V[i] === 0) continue;
    const last = out.at(-1);
    if (last && last.end === i * G && last.lesson === L[i] && last.visit === V[i]) last.end = (i + 1) * G;
    else out.push({ start: i * G, end: (i + 1) * G, lesson: L[i], visit: V[i] });
  }
  return out;
}

/** [start, end) にかかる区間のうち、いちばん多い台数（定期レッスンと通常レッスンの合計。来店予定は含めない） */
export const parkingPeak = (runs: Run[], start: number, end: number) =>
  runs.filter((r) => r.start < end && start < r.end).reduce((m, r) => Math.max(m, r.lesson), 0);

/** 駐車場の台数を数える予約か：定期レッスンの回、または区分が「通常レッスン」で台数が1台以上（DB の判定と同じ） */
export const countsParking = (r: { lesson_id: number | null; category: string; parking: number; status: string; deleted_at: string | null }) =>
  (r.lesson_id != null || r.category === "lesson") && r.parking > 0 && r.status !== "cancelled" && r.status !== "released" && !r.deleted_at;

/** 上限に近い（あと NEAR 台以内）か */
export const isNear = (r: Run, limit: number) => r.lesson + r.visit >= limit - NEAR;

/** 来店予定の印：同じ15分の枠の来店予定を1つにまとめる（「15:00頃 2件」） */
export function visitGroups(visits: VisitRow[]): { min: number; items: VisitRow[] }[] {
  const by = new Map<number, VisitRow[]>();
  for (const v of visits) {
    const m = fromISO(v.visit_at).min;
    by.set(m, [...(by.get(m) ?? []), v]);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([min, items]) => ({ min, items }));
}
