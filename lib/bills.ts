// 会場費の請求（定期レッスン×月）。金額は税込のまま扱う。集計と CSV は画面に依存しない純粋な関数（テストからも使う）
import { supabase } from "@/lib/supabase";

export type BillRow = {
  id: number; lesson_id: number; month: string; student_name: string; teacher: string | null; course: string | null;
  plan_count: number | null; monthly_fee: number | null; venue_rate: number | null; venue_fee: number;
  status: "unpaid" | "paid"; paid_on: string | null; note: string | null;
};
export const BILL_COLS = "id, lesson_id, month, student_name, teacher, course, plan_count, monthly_fee, venue_rate, venue_fee, status, paid_on, note";
export const BILL_STATUS = { unpaid: "未収", paid: "入金済" } as const;

/** その月（YYYY-MM）の請求 */
export async function fetchBills(month: string) {
  return supabase.from("lesson_bills").select(BILL_COLS).eq("month", `${month}-01`)
    .order("teacher", { nullsFirst: false }).order("student_name").returns<BillRow[]>();
}

export type BillSummary = {
  count: number; total: number; paid: number; unpaid: number;
  byTeacher: { teacher: string; count: number; total: number; unpaid: number }[];
};
/** 会場費の集計：合計・入金済・未収と、講師別 */
export function summarize(bills: BillRow[]): BillSummary {
  const by = new Map<string, { teacher: string; count: number; total: number; unpaid: number }>();
  let total = 0, paid = 0;
  for (const b of bills) {
    total += b.venue_fee;
    if (b.status === "paid") paid += b.venue_fee;
    const k = b.teacher || "（講師なし）";
    const t = by.get(k) ?? { teacher: k, count: 0, total: 0, unpaid: 0 };
    t.count++; t.total += b.venue_fee;
    if (b.status !== "paid") t.unpaid += b.venue_fee;
    by.set(k, t);
  }
  return { count: bills.length, total, paid, unpaid: total - paid,
    byTeacher: [...by.values()].sort((a, b) => b.total - a.total || a.teacher.localeCompare(b.teacher, "ja")) };
}

/** 請求の CSV（Excel で文字化けしないよう BOM 付き UTF-8） */
export function billsCSV(bills: BillRow[]) {
  const head = ["対象月", "生徒", "講師", "コース", "プラン", "月謝", "会場費（%）", "会場費（円）", "入金状況", "入金日", "備考"];
  const esc = (v: string | number) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = bills.map((b) => [b.month.slice(0, 7), b.student_name, b.teacher ?? "", b.course ?? "", b.plan_count ? `月${b.plan_count}回` : "",
    b.monthly_fee ?? "", b.venue_rate ?? "", b.venue_fee, BILL_STATUS[b.status], b.paid_on ?? "", b.note ?? ""].map(esc).join(","));
  return "﻿" + [head.join(","), ...lines].join("\r\n");
}
