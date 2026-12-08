// 管理画面のデータ操作。すべてログイン中の管理者の権限で行い、可否は DB の RLS が判定する
import { supabase } from "@/lib/supabase";
import { fromISO, toISO, addDays } from "@/lib/date";
import { fmtMin } from "@/lib/types";
import { CATEGORIES, PAYMENTS, STATUSES, type Category, type Payment, type Status } from "@/lib/booking";

export type ReservationRow = {
  id: number; room_id: number; start_at: string; end_at: string;
  name: string; school: string | null; source: string | null;
  status: Status; created_at: string; cancelled_at: string | null;
  category: Category; teacher: string | null; course: string | null; people: number;
  contact: string | null; staff: string | null; note: string | null; payment: Payment;
  extras: string[]; discount: number; price_override: number | null; deleted_at: string | null;
  price_base: number; price_extras: number; price_net: number; price_tax: number; price_total: number;
  series_id: string | null;
  /** 定期レッスンの1回（migration 012） */
  lesson_id: number | null; parking: number;
  /** 臨時変更した回の元の日時・部屋（migration 013） */
  moved_from: string | null; moved_from_room: number | null;
  /** お客さんのメールアドレス（任意。migration 025）と、取り消した人（customer＝お客さんが取り消しリンクから） */
  email?: string | null; cancelled_by?: string | null;
};
export const RESERVATION_COLS =
  "id, room_id, start_at, end_at, name, school, source, status, created_at, cancelled_at, category, teacher, course, people, contact, staff, note, payment, extras, discount, price_override, deleted_at, price_base, price_extras, price_net, price_tax, price_total, series_id, lesson_id, parking, moved_from, moved_from_room, email, cancelled_by";
export type RoomRow = {
  id: number; name: string; color: string; capacity: number | null;
  description: string | null; sort_order: number; is_public: boolean;
  instruments: string | null; is_hall: boolean; target_rate: number; sales_target: number;
};
export const ROOM_COLS = "id, name, color, capacity, description, sort_order, is_public, instruments, is_hall, target_rate, sales_target";

/** 期間内の予約（削除したものは除く）。1回に1000件までしか返らないので、分けて全部読む */
export async function fetchReservations(from: string, to: string): Promise<{ data: ReservationRow[] | null; error: { code?: string; message: string } | null }> {
  const all: ReservationRow[] = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await supabase.from("reservations").select(RESERVATION_COLS)
      .gte("start_at", toISO(from, 0)).lt("start_at", toISO(addDays(to, 1), 0))
      .is("deleted_at", null)
      .order("start_at").order("id").range(i, i + 999).returns<ReservationRow[]>();
    if (error) return { data: null, error };
    all.push(...(data ?? []));
    if (!data || data.length < 1000) return { data: all, error: null };
  }
}

export async function fetchAllRooms() {
  return supabase.from("rooms").select(ROOM_COLS)
    .order("sort_order").order("id").returns<RoomRow[]>();
}

/** 定期レッスンの回（lesson_id のある予約）。月末の確定・臨時変更の画面で使う。開放した回も含む（削除したものは除く） */
export async function fetchLessonSessions(from: string, to: string) {
  const all: ReservationRow[] = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await supabase.from("reservations").select(RESERVATION_COLS)
      .not("lesson_id", "is", null).is("deleted_at", null)
      .gte("start_at", toISO(from, 0)).lt("start_at", toISO(addDays(to, 1), 0))
      .order("start_at").order("id").range(i, i + 999).returns<ReservationRow[]>();
    if (error) return { data: null, error };
    all.push(...(data ?? []));
    if (!data || data.length < 1000) return { data: all, error: null };
  }
}

/** 講師マスタ（migration 012） */
export type TeacherRow = { id: number; name: string; active: boolean; sort_order: number };
export const fetchTeachers = () =>
  supabase.from("teachers").select("id, name, active, sort_order").order("sort_order").order("id").returns<TeacherRow[]>();

/** 定期レッスン（migration 012）。時刻は "HH:MM:SS" */
export type LessonRow = {
  id: number; student_name: string; school: string | null; teacher: string | null; course: string | null;
  contact: string | null; note: string | null; room_id: number; weekday: number; start_time: string; end_time: string;
  plan_count: number | null; monthly_fee: number | null; venue_rate: number | null; venue_fee: number | null;
  parking: number; starts_on: string; ends_on: string | null; hold_until: string | null; auto_extend: boolean;
};
export const LESSON_COLS =
  "id, student_name, school, teacher, course, contact, note, room_id, weekday, start_time, end_time, plan_count, monthly_fee, venue_rate, venue_fee, parking, starts_on, ends_on, hold_until, auto_extend";
export const fetchLessons = () =>
  supabase.from("lessons").select(LESSON_COLS).order("weekday").order("start_time").order("id").returns<LessonRow[]>();

/** 定期レッスンの前後の余白・駐車場の設定 */
export type LessonSettings = { lesson_buffer_min: number; parking_limit: number; parking_notice_threshold: number; lesson_warn_from_day: number };
export const DEFAULT_LESSON_SETTINGS: LessonSettings = { lesson_buffer_min: 30, parking_limit: 9, parking_notice_threshold: 4, lesson_warn_from_day: 20 };
export async function fetchLessonSettings(): Promise<LessonSettings> {
  let { data, error } = await supabase.from("shop_settings").select("lesson_buffer_min, parking_limit, parking_notice_threshold, lesson_warn_from_day").eq("id", 1).maybeSingle();
  // migration 014 の前は lesson_warn_from_day の列がない：ほかの設定だけ読む
  if (error) ({ data } = await supabase.from("shop_settings").select("lesson_buffer_min, parking_limit, parking_notice_threshold").eq("id", 1).maybeSingle());
  return { ...DEFAULT_LESSON_SETTINGS, ...(data ?? {}) };
}

export type PriceSettings = { base_per_hour: number; add_per_person: number; hall_per_hour: number; tax_rate: number; public_charge: boolean };
export type HallExtra = { id: number; name: string; price: number; unit: "hour" | "once"; sort_order: number; active: boolean };
export type Quote = { base: number; extras: number; net: number; tax: number; total: number };

export const fetchHallExtras = () =>
  supabase.from("hall_extras").select("id, name, price, unit, sort_order, active").order("sort_order").order("id").returns<HallExtra[]>();

/** 料金の見積もり（DB の quote_price。保存時・CSV と同じ計算） */
export async function quotePrice(p: { category: string; room_id: number; start_at: string; end_at: string; people: number;
  extras: string[]; discount: number; price_override: number | null }): Promise<Quote | null> {
  const { data, error } = await supabase.rpc("quote_price", {
    p_category: p.category, p_room_id: p.room_id, p_start_at: p.start_at, p_end_at: p.end_at, p_people: p.people,
    p_extras: p.extras, p_discount: p.discount, p_override: p.price_override });
  return error ? null : ((data as Quote[])?.[0] ?? null);
}

/** 集計・予約表の時間帯（設定。migration 008 の前や読めないときは 9:00〜21:00） */
export async function fetchWindow(): Promise<{ open: number; close: number }> {
  const { data } = await supabase.from("shop_settings").select("analysis_open, analysis_close").eq("id", 1).maybeSingle();
  const m = (t?: string) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);
  const open = m(data?.analysis_open), close = m(data?.analysis_close);
  return open != null && close != null && close > open ? { open, close } : { open: 9 * 60, close: 21 * 60 };
}

export const yen = (n: number) => `¥${Math.round(n).toLocaleString("ja-JP")}`;

/** DB のエラーを、店頭で読んでわかる文に */
export function explain(error: { code?: string; message: string } | null): string {
  if (!error) return "";
  switch (error.code) {
    case "23P01": return "その時間には入れられません。ほかの予約と重なっているか、定期レッスンがすでに2件入っています（定期レッスンは、同じ部屋・同じ時間に2件まで。定期レッスンと、一般貸出などの予約は、重ねられません）。";
    case "PK001": return error.message || "駐車場の上限を超えます。";
    case "23503": return "この部屋には予約が残っているため削除できません。代わりに「非公開」にしてください。";
    case "23514": return "入力内容を確認してください（文字数・時刻の単位など）。";
    case "42501": return "権限がありません。管理者のアカウントでログインしているか確認してください。";
    case "P0001": return error.message;
    default: return `保存できませんでした（${error.message}）`;
  }
}

/** 予約の表示用 */
export function describe(r: ReservationRow) {
  const s = fromISO(r.start_at), e = fromISO(r.end_at);
  return { date: s.date, start: s.min, end: e.date === s.date ? e.min : 24 * 60, time: `${fmtMin(s.min)}〜${fmtMin(e.min)}` };
}

const fmtStamp = (iso: string | null) => {
  if (!iso) return "";
  const d = fromISO(iso);
  return `${d.date} ${fmtMin(d.min)}`;
};
export const sourceLabel = (s: string | null) => (s === "admin" ? "電話・店頭（管理者）" : s ?? "");

/** 予約一覧の CSV（Excel で文字化けしないよう BOM 付き UTF-8） */
export function toCSV(rows: ReservationRow[], rooms: RoomRow[]) {
  const head = ["予約ID", "日付", "開始", "終了", "部屋", "区分", "利用者名", "学校名", "講師", "コース", "人数", "予約状況", "支払状況",
    "ホール追加楽器", "割引", "料金手動修正", "基本料金", "追加料金", "税抜", "消費税", "税込",
    "連絡先", "受付担当", "備考", "流入元", "作成日時", "キャンセル日時"];
  const esc = (v: string | number) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = rows.map((r) => {
    const d = describe(r);
    return [r.id, d.date, fmtMin(d.start), fmtMin(d.end), rooms.find((x) => x.id === r.room_id)?.name ?? r.room_id,
      CATEGORIES[r.category]?.label ?? r.category, r.name, r.school ?? "", r.teacher ?? "", r.course ?? "", r.people,
      STATUSES[r.status] ?? r.status, PAYMENTS[r.payment] ?? r.payment,
      (r.extras ?? []).join("・"), r.discount, r.price_override ?? "", r.price_base, r.price_extras, r.price_net, r.price_tax, r.price_total,
      r.contact ?? "", r.staff ?? "", r.note ?? "",
      sourceLabel(r.source), fmtStamp(r.created_at), fmtStamp(r.cancelled_at)].map(esc).join(",");
  });
  return "﻿" + [head.join(","), ...lines].join("\r\n");
}

export function download(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export { fmtStamp };
