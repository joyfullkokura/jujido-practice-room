"use client";
import { fail } from "@/components/FailDialog";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { nowJST } from "@/lib/date";
import { BILL_STATUS, billsCSV, fetchBills, summarize, type BillRow } from "@/lib/bills";
import { download, explain, yen } from "@/lib/admin";
import { shift } from "@/lib/lessonMonth";
import { Badge, Button, Notice, SectionTitle, inputCls } from "@/components/ui";

/** 会場費の請求・入金管理（定期レッスン）：月ごとに請求を作成・表示し、入金の状況を付ける。金額は税込 */
export default function VenueFeesView({ initialMonth }: { initialMonth?: string }) {
  const [month, setMonth] = useState(() => initialMonth ?? nowJST().date.slice(0, 7));
  const [bills, setBills] = useState<BillRow[]>([]);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [edit, setEdit] = useState<BillRow | null>(null);

  // その月の請求を（足りない分だけ）作ってから読む。作るのは来月分まで
  const load = useCallback(async () => {
    setError(""); setInfo("");
    if (month <= shift(nowJST().date.slice(0, 7), 1)) {
      const { data, error } = await supabase.rpc("generate_lesson_bills", { p_month: `${month}-01` });
      if (error) setError(explain(error));
      else {
        const g = (data as { created: number; existing: number; skipped: number }[])?.[0];
        if (g?.skipped) setInfo(`会場費が未設定の定期レッスンが ${g.skipped}件 あるため、請求を作っていません（「定期レッスン」で設定してください）。`);
      }
    }
    const r = await fetchBills(month);
    if (r.error) setError(explain(r.error));
    setBills(r.data ?? []);
  }, [month]);
  useEffect(() => { load(); }, [load]);

  const sum = useMemo(() => summarize(bills), [bills]);
  const statusSelect = (b: BillRow, label: string) => (
    <select aria-label={label} value={b.status} onChange={(e) => setStatus(b, e.target.value as BillRow["status"])}
      className={`h-10 rounded-sm border bg-white px-2 text-sm md:h-9 ${b.status === "unpaid" ? "border-red-300 font-semibold text-red-700" : "border-neutral-300"}`}>
      {(Object.keys(BILL_STATUS) as (keyof typeof BILL_STATUS)[]).map((k) => <option key={k} value={k}>{BILL_STATUS[k]}</option>)}
    </select>
  );

  async function patch(b: BillRow, p: Partial<Pick<BillRow, "status" | "paid_on" | "venue_fee" | "monthly_fee" | "venue_rate" | "note">>) {
    setError("");
    const { error } = await supabase.from("lesson_bills").update(p).eq("id", b.id);
    if (error) return fail("保存", error);
    setBills((xs) => xs.map((x) => (x.id === b.id ? { ...x, ...p } : x)));
  }
  const setStatus = (b: BillRow, status: BillRow["status"]) => patch(b, { status, paid_on: status === "paid" ? nowJST().date : null });
  async function payAll() {
    const targets = bills.filter((b) => b.status === "unpaid");
    if (!targets.length || !confirm(`${month.replace("-", "年")}月の未収 ${targets.length}件（${yen(sum.unpaid)}）をすべて入金済みにしますか？`)) return;
    const { error } = await supabase.from("lesson_bills").update({ status: "paid", paid_on: nowJST().date }).in("id", targets.map((b) => b.id));
    if (error) return fail("入金済みへの変更", error);
    load();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input type="month" aria-label="月" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className={`${inputCls} max-w-44 tabular-nums`} />
        <div className="flex">
          <Button className="rounded-r-none px-3" aria-label="前の月" onClick={() => setMonth(shift(month, -1))}>‹</Button>
          <Button className="-ml-px rounded-l-none px-3" aria-label="次の月" onClick={() => setMonth(shift(month, 1))}>›</Button>
        </div>
        <Button className="ml-auto" onClick={() => download(`lesson_fees_${month}.csv`, billsCSV(bills))} disabled={!bills.length}>CSV（この月の会場費）</Button>
      </div>
      {error && <Notice>{error}</Notice>}
      {info && <Notice tone="info">{info}</Notice>}

      <dl className="grid grid-cols-3 divide-x divide-neutral-200 border-y border-neutral-200 tabular-nums" data-testid="venue-summary">
        <div className="py-3 pr-3"><dt className="text-xs text-neutral-500">会場費（店の利益）・{sum.count}件</dt><dd className="text-xl font-bold">{yen(sum.total)}</dd></div>
        <div className="p-3"><dt className="text-xs text-neutral-500">入金済</dt><dd className="text-xl font-bold">{yen(sum.paid)}</dd></div>
        <div className="p-3"><dt className="text-xs text-neutral-500">未収</dt><dd className="text-xl font-bold text-red-700">{yen(sum.unpaid)}</dd></div>
      </dl>

      {/* スマホ：1件ずつのカード（入金の選択を横スクロールなしで押せる） */}
      <ul className="divide-y divide-neutral-200 border-y border-neutral-200 md:hidden" aria-label="会場費の請求（カード）">
        {bills.map((b) => (
          <li key={b.id} className="py-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-base font-semibold">{b.student_name}{b.course && <span className="ml-2 text-xs font-normal text-neutral-500">{b.course}</span>}</span>
              <span className="shrink-0 text-lg font-bold tabular-nums">{yen(b.venue_fee)}</span>
            </div>
            <p className="mt-0.5 text-xs text-neutral-600 tabular-nums">
              {b.teacher ?? "講師なし"}　{b.plan_count ? `月${b.plan_count}回` : ""}　{b.monthly_fee != null ? `月謝 ${yen(b.monthly_fee)}` : ""}{b.venue_rate != null ? `（会場費 ${b.venue_rate}%）` : ""}
            </p>
            <div className="mt-2 flex items-center gap-2">
              {statusSelect(b, `${b.student_name} の入金状況`)}
              {b.paid_on && <span className="text-xs text-neutral-500 tabular-nums">{b.paid_on.slice(5).replace("-", "/")}</span>}
              <Button className="ml-auto h-10" onClick={() => setEdit(b)}>金額・備考</Button>
            </div>
          </li>
        ))}
      </ul>

      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[44rem] text-sm tabular-nums" aria-label="会場費の請求">
          <thead>
            <tr className="border-b border-neutral-200 text-left text-xs text-neutral-500">
              {["生徒", "講師", "プラン", "月謝", "会場費", "入金", ""].map((h) => <th key={h} className="py-2 pr-3 font-semibold">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-200">
            {bills.map((b) => (
              <tr key={b.id} data-bill={b.id} data-unpaid={b.status === "unpaid" || undefined}>
                <td className="py-2 pr-3 font-semibold">{b.student_name}{b.course && <span className="ml-2 text-xs font-normal text-neutral-500">{b.course}</span>}</td>
                <td className="py-2 pr-3">{b.teacher}</td>
                <td className="py-2 pr-3">{b.plan_count ? `月${b.plan_count}回` : "—"}</td>
                <td className="py-2 pr-3 text-right">{b.monthly_fee != null ? yen(b.monthly_fee) : "—"}</td>
                <td className="py-2 pr-3 text-right font-semibold">{yen(b.venue_fee)}{b.venue_rate != null && <span className="ml-1 text-xs font-normal text-neutral-500">{b.venue_rate}%</span>}</td>
                <td className="py-1.5 pr-3">
                  {statusSelect(b, `${b.student_name} の入金`)}
                  {b.paid_on && <span className="ml-2 text-xs text-neutral-500">{b.paid_on.slice(5).replace("-", "/")}</span>}
                </td>
                <td className="py-1.5 text-right"><Button className="h-9" onClick={() => setEdit(b)}>金額・備考</Button></td>
              </tr>
            ))}
          </tbody>
          {bills.length > 0 && (
            <tfoot>
              <tr className="border-t-2 border-neutral-300 font-bold">
                <td className="py-2 pr-3" colSpan={4}>合計（{sum.count}件）</td>
                <td className="py-2 pr-3 text-right">{yen(sum.total)}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {!bills.length && !error && <p className="py-8 text-center text-sm text-neutral-500">この月の会場費の請求はありません</p>}
      {sum.unpaid > 0 && <Button onClick={payAll}>この月の未収をすべて入金済みにする</Button>}

      <section>
        <SectionTitle>講師別の請求</SectionTitle>
        <ul className="divide-y divide-neutral-200 text-sm tabular-nums" aria-label="講師別の請求">
          {sum.byTeacher.map((t) => (
            <li key={t.teacher} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-0.5 py-2">
              <span className="min-w-0 truncate"><span className="font-semibold">{t.teacher}</span><span className="ml-2 text-xs text-neutral-500">{t.count}件</span></span>
              <span className="text-right">{yen(t.total)}</span>
              <span className={`min-w-24 text-right ${t.unpaid > 0 ? "font-semibold text-red-700" : "text-neutral-500"}`}>{t.unpaid > 0 ? `未収 ${yen(t.unpaid)}` : <Badge>入金済</Badge>}</span>
            </li>
          ))}
          {!sum.byTeacher.length && <li className="py-4 text-center text-neutral-500">ありません</li>}
        </ul>
      </section>

      {edit && <EditBill bill={edit} onClose={() => setEdit(null)} onSave={async (p) => { await patch(edit, p); setEdit(null); }} />}
    </div>
  );
}

function EditBill({ bill, onClose, onSave }: { bill: BillRow; onClose: () => void; onSave: (p: { monthly_fee: number | null; venue_fee: number; venue_rate: number | null; note: string | null }) => void }) {
  const [fee, setFee] = useState(bill.monthly_fee);
  const [venue, setVenue] = useState(bill.venue_fee);
  const [note, setNote] = useState(bill.note ?? "");
  const [err, setErr] = useState("");
  const num = (v: string) => (v === "" ? null : Number(v));
  return (
    <div role="dialog" aria-label="請求の金額・備考" className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center">
      <form className="w-full max-w-md space-y-4 border border-neutral-200 bg-white p-5" onSubmit={(e) => {
        e.preventDefault();
        if (fee != null && fee > 0 && venue > fee) return setErr("会場費が月謝を超えています。");   // 月謝が未入力（0）のときは比較しない
        onSave({ monthly_fee: fee, venue_fee: venue, venue_rate: fee ? Math.round((venue * 10000) / fee) / 100 : null, note: note.trim() || null });
      }}>
        <h3 className="text-lg font-bold">{bill.student_name}　{bill.month.slice(0, 7).replace("-", "年")}月分</h3>
        <label className="block text-sm font-semibold">月謝（円）
          <input aria-label="請求の月謝" type="number" min={0} className={`${inputCls} mt-1 tabular-nums`} value={fee ?? ""} onChange={(e) => setFee(num(e.target.value))} />
        </label>
        <label className="block text-sm font-semibold">会場費（円）
          <input aria-label="請求の会場費" type="number" min={0} className={`${inputCls} mt-1 tabular-nums`} value={venue} onChange={(e) => setVenue(Number(e.target.value))} />
        </label>
        <label className="block text-sm font-semibold">備考（月の途中の開始・お休みなど）
          <input aria-label="請求の備考" maxLength={200} className={`${inputCls} mt-1`} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {err && <Notice>{err}</Notice>}
        <div className="flex gap-2"><Button type="submit" variant="primary">保存</Button><Button onClick={onClose}>閉じる</Button></div>
      </form>
    </div>
  );
}
