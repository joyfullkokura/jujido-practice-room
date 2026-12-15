"use client";
// 定期レッスンの回を、「この回のみ／この回以降／すべて」から範囲を選んで、削除する・駐車場の台数を変える（共通のダイアログ）。
// 選んだ範囲の件数・日付の範囲は、サーバーの「確認だけ」（p_dry_run = true）で数えて、確認の文に出す。実行するとき（p_dry_run = false）も同じ数え方。
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { fail } from "@/components/FailDialog";
import BottomSheet from "@/components/BottomSheet";
import { Notice } from "@/components/ui";
import { explain } from "@/lib/admin";
import { nowJST } from "@/lib/date";
import { rangeText } from "@/lib/scope";

export type Scope = "one" | "from" | "all";
type DeleteInfo = { n_delete: number; n_keep: number; n_past_free: number; first_day: string | null; last_day: string | null; keep_months: string; unpaid_months: string };
type ParkingInfo = { n_target: number; n_changed: number; n_over: number; max_total: number; parking_limit: number; first_day: string | null; last_day: string | null };

const mdShort = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

const LABEL: Record<Scope, string> = { one: "この回のみ", from: "この回以降", all: "すべて" };

/** 範囲の選び方（削除・台数の変更で共通）。ラジオボタン3つ */
export function ScopePicker({ value, onChange, hints }: { value: Scope; onChange: (s: Scope) => void; hints: Record<Scope, string> }) {
  return (
    <div role="radiogroup" aria-label="範囲" className="divide-y divide-neutral-200 border-y border-neutral-200" data-testid="scope-picker">
      {(["one", "from", "all"] as Scope[]).map((k) => (
        <label key={k} className={`flex cursor-pointer items-start gap-3 px-1 py-3 ${value === k ? "bg-accent-soft/50" : ""}`}>
          <input type="radio" name="scope" value={k} checked={value === k} onChange={() => onChange(k)} className="mt-1 size-5 shrink-0 accent-[#2f55c4]" />
          <span className="min-w-0"><span className="block text-[15px] font-semibold">{LABEL[k]}</span><span className="block text-xs text-neutral-500">{hints[k]}</span></span>
        </label>
      ))}
    </div>
  );
}

export default function LessonScopeDialog({ mode, reservationId, name, date, parking, onClose, onDone, onVenueFees }: {
  mode: "delete" | "parking";
  reservationId: number; name: string; date: string; parking: number;
  onClose: () => void;
  /** 実行できたあと（画面の読み直しなど） */
  onDone: () => void;
  /** 売上 → 会場費（定期レッスン）を、その月（YYYY-MM）で開く（未収の請求がある月の回を消すとき、リンクに使う） */
  onVenueFees?: (month: string) => void;
}) {
  const [scope, setScope] = useState<Scope>("one");
  const [past, setPast] = useState(false);
  const [n, setN] = useState(parking);
  const [info, setInfo] = useState<DeleteInfo | ParkingInfo | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const isDel = mode === "delete";

  const call = (dry: boolean) => isDel
    ? supabase.rpc("delete_lesson_sessions", { p_reservation: reservationId, p_scope: scope, p_include_past: scope === "all" && past, p_dry_run: dry })
    : supabase.rpc("set_lesson_parking", { p_reservation: reservationId, p_scope: scope, p_parking: n, p_dry_run: dry });

  // 範囲・台数・「過去も」を変えるたびに、サーバーで件数を数え直す（確認だけ。何も変えない）
  useEffect(() => {
    let live = true;
    setInfo(null); setErr("");
    const t = setTimeout(async () => {
      const { data, error } = await call(true);
      if (!live) return;
      if (error) return setErr(explain(error));
      setInfo(((data as unknown[]) ?? [])[0] as DeleteInfo | ParkingInfo);
    }, 120);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, past, n]);

  async function run() {
    setBusy(true);
    const { error } = await call(false);
    setBusy(false);
    if (error) return fail(isDel ? "削除" : "台数の変更", error);
    onDone();
  }

  const di = isDel ? (info as DeleteInfo | null) : null, pi = !isDel ? (info as ParkingInfo | null) : null;
  const target = di ? di.n_delete : pi ? pi.n_target : 0;
  const range = rangeText((di ?? pi)?.first_day ?? null, (di ?? pi)?.last_day ?? null, Number(nowJST().date.slice(0, 4)));
  const keepMonths = di?.keep_months ? di.keep_months.split(",").map((m) => `${Number(m.slice(5, 7))}月`).join("・") : "";
  const unpaid = di?.unpaid_months ? di.unpaid_months.split(",") : [];   // 未収の会場費の請求がある月（その月の回を消すとき、請求は自動では変わらないと知らせる）
  const valid = isDel ? true : Number.isInteger(n) && n >= 0 && n <= 20;

  return (
    <BottomSheet onClose={onClose} label={isDel ? "定期レッスンの回を削除" : "駐車場の台数を変更"}
      footer={(
        <div className="shrink-0 space-y-2 border-t border-neutral-200 bg-white px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button type="button" onClick={run} disabled={busy || !info || !valid || (isDel && target === 0)} data-testid="scope-confirm"
            className={`h-12 w-full rounded-sm text-base font-semibold text-white disabled:opacity-50 ${isDel ? "bg-red-700" : "bg-accent"}`}>
            {busy ? "処理中…" : isDel ? "削除する" : "変更する"}
          </button>
          <button type="button" onClick={onClose} className="h-11 w-full rounded-sm border border-neutral-300 text-sm font-semibold">やめる</button>
        </div>
      )}>
      <div className="space-y-4 pt-1 pb-4">
        <div>
          <h2 className="text-xl font-bold">{isDel ? "定期レッスンの回を削除" : "駐車場の台数を変更"}</h2>
          <p className="mt-1 text-sm text-neutral-600">{name}（{mdShort(date)} の回）</p>
        </div>
        {!isDel && (
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-neutral-700">駐車場の台数（0〜20台）</span>
            <input aria-label="駐車場の台数" type="number" min={0} max={20} inputMode="numeric" value={n} onChange={(e) => setN(Math.min(20, Math.max(0, Math.round(Number(e.target.value) || 0))))}
              className="h-12 w-full rounded-sm border border-neutral-300 px-3 text-[17px] tabular-nums outline-none focus:border-accent" />
          </label>
        )}
        <ScopePicker value={scope} onChange={(s) => { setScope(s); if (s !== "all") setPast(false); }} hints={isDel
          ? { one: "この回だけを消します（ほかの回は、そのまま）", from: "この回と、これより後の回をすべて消します。この定期は、この回の前で終わりになります", all: "この定期の回を、今日以降すべて消します。この定期は終了になります" }
          : { one: "この回だけの台数を変えます（臨時の台数）", from: "この回と、これより後の回の台数を変えます。これから作る回も、この台数になります", all: "この定期の今日以降の回すべての台数を変えます。これから作る回も、この台数になります" }} />
        {isDel && scope === "all" && !!di && di.n_past_free > 0 && (
          <label className="flex items-start gap-3 text-sm" data-testid="scope-past">
            <input type="checkbox" checked={past} onChange={(e) => setPast(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[#2f55c4]" />
            <span>過去の回も削除する（過去 <b className="tabular-nums">{di.n_past_free}件</b>。チェックしないと、今日以降だけ消します）</span>
          </label>
        )}
        {err && <Notice>{err}</Notice>}
        {!err && !info && <p className="text-sm text-neutral-500" role="status">件数を数えています…</p>}
        {!!info && isDel && di && (
          <p className="border-l-2 border-red-600 bg-red-50 px-3 py-2 text-[15px] font-semibold text-red-800 tabular-nums" data-testid="scope-summary">
            {di.n_delete === 0 ? "削除できる回がありません。" : `${LABEL[scope]} ${di.n_delete}件（${range}${scope !== "one" && di.first_day === di.last_day ? "〜" : ""}）を削除します。`}
            <span className="block text-xs font-normal">{scope === "all" && !past ? "今日以降の回だけです。" : ""}この回の駐車場の押さえ（台数）も、一緒になくなります。</span>
          </p>
        )}
        {!!info && isDel && !!di && di.n_keep > 0 && (
          <Notice tone="warn">入金済みの会場費の請求がある月（{keepMonths}）の回 {di.n_keep}件は、請求の元になっているので、削除されずに残ります。</Notice>
        )}
        {!!info && isDel && !!di && di.n_delete > 0 && unpaid.length > 0 && (
          <div className="space-y-2 border-l-2 border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="scope-unpaid">
            {unpaid.map((m) => (
              <p key={m}>{Number(m.slice(5, 7))}月の会場費の請求は作成済みです。回数が変わる場合は、売上 → 会場費で金額を直してください。（請求は自動では変わりません）</p>
            ))}
            {onVenueFees && (
              <div className="flex flex-wrap gap-2">
                {unpaid.map((m) => (
                  <button key={m} type="button" data-testid="scope-venue-link" onClick={() => onVenueFees(m)}
                    className="h-10 rounded-sm border border-amber-600 bg-white px-3 text-sm font-semibold text-amber-900">売上 → 会場費（{Number(m.slice(5, 7))}月）を開く</button>
                ))}
              </div>
            )}
          </div>
        )}
        {!!info && !isDel && pi && (
          <p className="border-l-2 border-accent bg-accent-soft px-3 py-2 text-[15px] font-semibold tabular-nums" data-testid="scope-summary">
            {pi.n_target === 0 ? "変えられる回がありません（予定・確定の回だけ変えられます）。" : `${LABEL[scope]} ${pi.n_target}件（${range}）の駐車場を ${n}台にします。`}
            {pi.n_target > 0 && <span className="block text-xs font-normal">{pi.n_changed === 0 ? "いまと同じ台数です（変わる回はありません）。" : `台数が変わるのは ${pi.n_changed}件です。`}</span>}
          </p>
        )}
        {!!info && !isDel && pi && pi.n_over > 0 && (
          <Notice tone="warn">駐車場が{pi.parking_limit}台を超えています（最大{pi.max_total}台）。超える回は {pi.n_over}件あります。注意だけで、変更はできます。</Notice>
        )}
      </div>
    </BottomSheet>
  );
}
