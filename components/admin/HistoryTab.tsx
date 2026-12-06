"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { WEEKDAYS, fromISO, toISO } from "@/lib/date";
import { fmtMin } from "@/lib/types";
import { CATEGORIES, PAYMENTS, STATUSES } from "@/lib/booking";
import { explain, sourceLabel, yen, type RoomRow } from "@/lib/admin";
import { Button, Field, Notice, SectionTitle, inputCls } from "@/components/ui";

type Entry = {
  id: number; at: string; actor_email: string | null; actor_kind: "admin" | "public" | "system";
  table_name: string; row_id: string | null; action: "insert" | "update" | "delete";
  before: Record<string, unknown> | null; after: Record<string, unknown> | null;
};

const TABLES: Record<string, string> = {
  reservations: "予約", rooms: "部屋", closures: "予約不可", business_hours: "営業時間",
  price_settings: "料金設定", hall_extras: "ホールの楽器", shop_settings: "集計の時間帯",
  lessons: "定期レッスン", teachers: "講師", lesson_bills: "会場費の請求", visits: "来店予定", absences: "不在", room_photos: "教室の写真",
};
const ACTIONS = { insert: "追加", update: "変更", delete: "削除" } as const;
/** 表示する項目と名前（ここにない列は履歴の画面には出さない。DB には残っている） */
const FIELDS: Record<string, string> = {
  room_id: "部屋", start_at: "開始", end_at: "終了", category: "区分", status: "予約状況", name: "名前", school: "学校名",
  teacher: "講師", course: "コース", people: "人数", contact: "連絡先", staff: "受付担当", note: "備考", payment: "支払状況",
  extras: "追加楽器", discount: "割引", price_override: "料金の手動修正", price_total: "料金（税込）", deleted_at: "削除",
  source: "流入元", color: "色", capacity: "定員", description: "説明", sort_order: "並び順", is_public: "公開",
  instruments: "常設楽器", is_hall: "ホール", target_rate: "目標稼働率(%)", sales_target: "売上目標", reason: "理由",
  open_time: "開店", close_time: "閉店", is_closed: "定休日", base_per_hour: "基本料金/時", add_per_person: "2人目以降/人/時",
  hall_per_hour: "ホール料金/時", tax_rate: "消費税率(%)", public_charge: "一般予約を有料", price: "料金", unit: "単位", active: "使う",
  analysis_open: "集計の開始", analysis_close: "集計の終了",
  lesson_buffer_min: "前後の余白(分)", parking_limit: "駐車場の上限", parking_notice_threshold: "案内に切り替える台数",
  student_name: "生徒", weekday: "曜日", start_time: "開始時刻", end_time: "終了時刻", plan_count: "プラン", monthly_fee: "月謝",
  venue_rate: "会場費(%)", venue_fee: "会場費", parking: "駐車場", starts_on: "開始日", ends_on: "終了日", auto_extend: "仮押さえを自動で延長",
  lesson_id: "定期レッスン", moved_from: "元の日時", moved_from_room: "元の部屋",
  month: "対象月", paid_on: "入金日", cancelled_by: "取り消した人", email: "メールアドレス",
  visit_at: "来店予定", purpose: "目的", cars: "お車", stay_minutes: "在店時間", staff_name: "担当者",
};
const MONEY = new Set(["discount", "price_override", "price_total", "sales_target", "base_per_hour", "add_per_person", "hall_per_hour", "price", "monthly_fee", "venue_fee"]);
// 同じ操作で記録された履歴は1行にまとめるので、1回に多めに読む
const PAGE = 200;
const isBlank = (k: string, v: unknown) => v == null || v === "" || (Array.isArray(v) && !v.length) || (k === "discount" && v === 0);

export default function HistoryTab({ rooms }: { rooms: RoomRow[] }) {
  const [table, setTable] = useState("");
  const [until, setUntil] = useState("");
  const [list, setList] = useState<Entry[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (offset: number) => {
    let q = supabase.from("audit_log").select("id, at, actor_email, actor_kind, table_name, row_id, action, before, after")
      .order("at", { ascending: false }).order("id", { ascending: false }).range(offset, offset + PAGE - 1);
    if (table) q = q.eq("table_name", table);
    if (until) q = q.lt("at", toISO(until, 24 * 60));
    const { data, error } = await q.returns<Entry[]>();
    if (error) return setError(explain(error));
    setError("");
    setList((xs) => (offset ? [...xs, ...(data ?? [])] : data ?? []));
    setMore((data?.length ?? 0) === PAGE);
  }, [table, until]);
  useEffect(() => { load(0); }, [load]);

  const fmt = (k: string, v: unknown): string => {
    if (v == null || v === "") return "—";
    if (k === "room_id" || k === "moved_from_room") return rooms.find((r) => r.id === v)?.name ?? `#${v}`;
    if (k === "category") return CATEGORIES[v as keyof typeof CATEGORIES]?.label ?? String(v);
    if (k === "status") return v === "paid" ? "入金済" : v === "unpaid" ? "未収" : STATUSES[v as keyof typeof STATUSES] ?? String(v);
    if (k === "payment") return PAYMENTS[v as keyof typeof PAYMENTS] ?? String(v);
    if (k === "source") return sourceLabel(String(v));
    if (k === "unit") return v === "hour" ? "1時間あたり" : "1回あたり";
    if (k === "deleted_at") return "削除";
    if (k === "cancelled_by") return v === "customer" ? "お客さん（予約の確認・取り消しページ）" : v === "admin" ? "お店" : String(v);
    if (k === "purpose") return ({ repair: "修理の相談", browse: "楽器を見たい", trial: "試奏したい", other: "その他" } as Record<string, string>)[String(v)] ?? String(v);
    if (k === "cars") return v === 0 ? "なし" : `${v}台`;
    if (k === "stay_minutes") return `${v}分`;
    if (k === "weekday") return `${WEEKDAYS[Number(v)]}曜日`;
    if (k === "plan_count") return `月${v}回`;
    if (k === "parking") return `${v}台`;
    if (k === "venue_rate") return `${v}%`;
    if (k === "lesson_id") return `#${v}`;
    if (typeof v === "boolean") return v ? "はい" : "いいえ";
    if (Array.isArray(v)) return v.length ? v.join("・") : "—";
    if (MONEY.has(k) && typeof v === "number") return yen(v);
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) { const d = fromISO(v); return `${d.date.slice(5).replace("-", "/")} ${fmtMin(d.min)}`; }
    if (typeof v === "string" && /^\d{2}:\d{2}:\d{2}$/.test(v)) return v.slice(0, 5);
    return String(v);
  };
  const who = (e: Entry) => (e.actor_kind === "public" ? "一般の予約画面" : e.actor_kind === "system" ? "SQL Editor（システム）" : e.actor_email ?? "管理者");
  const target = (e: Entry) => {
    const r = (e.after ?? e.before ?? {}) as Record<string, unknown>;
    if (e.table_name === "business_hours") return `${WEEKDAYS[Number(e.row_id)]}曜日`;
    if (e.table_name === "reservations") return `#${e.row_id}${r.name ? ` ${r.name}` : ""}`;
    if (e.table_name === "rooms" || e.table_name === "hall_extras" || e.table_name === "teachers") return String(r.name ?? `#${e.row_id}`);
    if (e.table_name === "visits") return String(r.name ?? `#${e.row_id}`);
    if (e.table_name === "absences") return String(r.staff_name ?? `#${e.row_id}`);
    if (e.table_name === "lessons") return String(r.student_name ?? `#${e.row_id}`);
    if (e.table_name === "lesson_bills") return `${String(r.student_name ?? `#${e.row_id}`)} ${typeof r.month === "string" ? r.month.slice(0, 7) : ""}`.trim();
    return e.row_id && e.row_id !== "1" ? `#${e.row_id}` : "";
  };

  const isDelete = (e: Entry) => e.action === "update" && !!e.after && "deleted_at" in e.after && !!e.after.deleted_at;
  const actionLabel = (e: Entry) => (isDelete(e) ? "削除" : ACTIONS[e.action]);
  /** 1件ぶん。showTime=false はまとめの中身（時刻は見出しにある） */
  const entryView = (e: Entry, showTime: boolean) => {
    const src = (e.action === "update" ? e.after : e.after ?? e.before) ?? {};
    // 追加・削除は値の入っている項目だけ
    const keys = Object.keys(src).filter((k) => FIELDS[k] && (e.action === "update" || (k !== "deleted_at" && !isBlank(k, src[k]))));
    return (
      <>
        <p className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
          {showTime && <span className="text-neutral-500">{fmt("at", e.at)}</span>}
          <span className="font-semibold">{TABLES[e.table_name] ?? e.table_name}{target(e) && `　${target(e)}`}を{actionLabel(e)}</span>
          {showTime && <span className="text-xs text-neutral-500">{who(e)}</span>}
        </p>
        {keys.length > 0 && (
          <p className="mt-0.5 text-xs text-neutral-600">
            {keys.map((k) => (
              <span key={k} className="mr-3 inline-block">
                {FIELDS[k]}：{e.action === "update" ? <>{fmt(k, e.before?.[k])} → <b className="text-neutral-900">{fmt(k, e.after?.[k])}</b></> : fmt(k, (e.after ?? e.before)?.[k])}
              </span>
            ))}
          </p>
        )}
      </>
    );
  };
  /** まとめの題名：例「予約 52件を追加　山本 花（11/27〜2027/11/26）」 */
  const groupTitle = (items: Entry[]) => {
    const e0 = items[0];
    const names = [...new Set(items.map((e) => target(e).replace(/^#\d+\s?/, "")).filter(Boolean))];
    const rows = items.map((e) => (e.after ?? e.before ?? {}) as Record<string, unknown>);
    const starts = rows.map((r) => r.start_at).filter((v): v is string => typeof v === "string").sort();
    const span = starts.length ? `（${fmt("start_at", starts[0])}〜${fmt("start_at", starts.at(-1))}）` : "";
    const who1 = names.length === 1 ? `　${names[0]}` : names.length > 1 ? `　${names[0]} ほか` : "";
    const act = items.every(isDelete) ? "削除" : ACTIONS[e0.action];
    return `${TABLES[e0.table_name] ?? e0.table_name} ${items.length}件を${act}${who1}${span}`;
  };
  /** 同じ操作（同じ時刻・同じ人・同じ表・同じ種類）で続けて記録されたものを1行にまとめる */
  const groups = useMemo(() => {
    const out: { key: string; items: Entry[] }[] = [];
    for (const e of list) {
      const k = `${e.at}|${e.actor_kind}|${e.actor_email}|${e.table_name}|${e.action}`;
      const last = out.at(-1);
      if (last && last.key === k) last.items.push(e);
      else out.push({ key: k, items: [e] });
    }
    return out;
  }, [list]);

  return (
    <div className="space-y-4">
      <SectionTitle>変更履歴</SectionTitle>
      <div className="grid grid-cols-2 gap-3 md:max-w-xl">
        <Field label="対象">
          <select value={table} onChange={(e) => setTable(e.target.value)} className={inputCls}>
            <option value="">すべて</option>
            {Object.entries(TABLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label="この日まで"><input type="date" value={until} onChange={(e) => setUntil(e.target.value)} className={`${inputCls} tabular-nums`} /></Field>
      </div>
      {error && <Notice>{error}</Notice>}
      <ul className="divide-y divide-neutral-200 border-y border-neutral-200" aria-label="変更履歴">
        {groups.map((g) => (g.items.length === 1 ? (
          <li key={g.key + g.items[0].id} className="py-2.5 text-sm">{entryView(g.items[0], true)}</li>
        ) : (
          <li key={g.key + g.items[0].id} className="py-2.5 text-sm" data-group={g.items.length}>
            <details>
              <summary className="cursor-pointer list-none">
                <span className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
                  <span className="text-neutral-500">{fmt("at", g.items[0].at)}</span>
                  <span className="font-semibold">{groupTitle(g.items)}</span>
                  <span className="text-xs text-neutral-500">{who(g.items[0])}</span>
                  <span className="text-xs text-accent">▸ {g.items.length}件の内容を見る</span>
                </span>
              </summary>
              <ul className="mt-2 divide-y divide-neutral-100 border-l-2 border-neutral-200 pl-3">
                {g.items.map((e) => <li key={e.id} className="py-1.5">{entryView(e, false)}</li>)}
              </ul>
            </details>
          </li>
        )))}
        {!list.length && !error && <li className="py-6 text-center text-sm text-neutral-500">履歴はまだありません</li>}
      </ul>
      {more && <Button onClick={() => load(list.length)}>さらに表示</Button>}
    </div>
  );
}
