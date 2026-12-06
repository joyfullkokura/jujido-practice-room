// 予約が入ったときのメール通知（管理画面側）：設定・送信の記録・「止めた／失敗した」の知らせ
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

export type NotifySettings = {
  enabled: boolean; to_email: string | null; from_email: string; subject_prefix: string; max_per_hour: number; function_url: string | null; admin_url: string;
  /** お客さん向けの確認メール（migration 025）。オフの間は送らず、予約フォームのメール欄も出さない */
  customer_mail_enabled?: boolean; customer_mail_per_hour?: number; site_url?: string;
};
export const NOTIFY_COLS_BASE = "enabled, to_email, from_email, subject_prefix, max_per_hour, function_url, admin_url";
export const NOTIFY_COLS = `${NOTIFY_COLS_BASE}, customer_mail_enabled, customer_mail_per_hour, site_url`;
export type BookingLimits = { max_days_ahead: number; ip_limit_hour: number; ip_limit_day: number; cancel_deadline_min?: number; cancel_try_hour?: number };
export const LIMIT_COLS_BASE = "max_days_ahead, ip_limit_hour, ip_limit_day";
export const LIMIT_COLS = `${LIMIT_COLS_BASE}, cancel_deadline_min, cancel_try_hour`;
export const DEFAULT_LIMITS: BookingLimits = { max_days_ahead: 60, ip_limit_hour: 10, ip_limit_day: 20, cancel_deadline_min: 120, cancel_try_hour: 10 };

export type OutboxKind = "admin_new" | "admin_cancel" | "customer_confirm";
export const KIND_LABEL: Record<OutboxKind, string> = { admin_new: "予約が入った（お店へ）", admin_cancel: "取り消された（お店へ）", customer_confirm: "確認メール（お客さんへ）" };
export type OutboxStatus = "pending" | "sending" | "sent" | "failed" | "throttled" | "disabled" | "test";
export type OutboxRow = {
  id: number; created_at: string; status: OutboxStatus; error: string | null; attempts: number; subject: string; kind?: OutboxKind;
  payload: { name?: string; date?: string; start?: string; end?: string; room?: string };
};
export const STATUS_LABEL: Record<OutboxStatus, string> = {
  pending: "送信待ち", sending: "送信中", sent: "送信済み", failed: "失敗", throttled: "上限で停止", disabled: "通知オフのため送らず", test: "テスト用（送らない）",
};

/** 最近のメール通知の記録（新しい順）。読めなければ null */
export async function fetchOutbox(limit = 30): Promise<OutboxRow[] | null> {
  const { data, error } = await supabase.from("mail_outbox").select("id, created_at, status, error, attempts, subject, payload, kind").order("id", { ascending: false }).limit(limit).returns<OutboxRow[]>();
  if (error) {   // migration 025 の前は kind の列がない
    const r = await supabase.from("mail_outbox").select("id, created_at, status, error, attempts, subject, payload").order("id", { ascending: false }).limit(limit).returns<OutboxRow[]>();
    return r.error ? null : (r.data ?? []);
  }
  return data ?? [];
}

/**
 * 管理画面の上に出す知らせ：直近24時間に、上限で止めたメール・失敗したメールがあるか。
 * migration 022 の前などで読めないときは、何も出さない（0件）
 */
export function useMailAlert(): { throttled: number; failed: number; reload: () => void } {
  const [v, setV] = useState({ throttled: 0, failed: 0 });
  const load = useCallback(async () => {
    try {
      const since = new Date(Date.now() - 24 * 3600e3).toISOString();
      const { data, error } = await supabase.from("mail_outbox").select("status").in("status", ["throttled", "failed"]).gte("created_at", since).limit(200);
      if (error) return;
      const rows = data ?? [];
      setV({ throttled: rows.filter((r) => r.status === "throttled").length, failed: rows.filter((r) => r.status === "failed").length });
    } catch { /* 読めないときは何も出さない */ }
  }, []);
  useEffect(() => { load(); }, [load]);
  return { ...v, reload: load };
}
