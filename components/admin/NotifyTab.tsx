"use client";
import { fail } from "@/components/FailDialog";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { explain } from "@/lib/admin";
import { fmtStamp } from "@/lib/admin";
import { DEFAULT_LIMITS, KIND_LABEL, LIMIT_COLS, LIMIT_COLS_BASE, NOTIFY_COLS, NOTIFY_COLS_BASE, STATUS_LABEL, fetchOutbox, type BookingLimits, type NotifySettings, type OutboxRow } from "@/lib/notify";
import { Badge, Button, Field, Notice, SectionTitle, inputCls } from "@/components/ui";

const ST_TONE = (s: string) => (s === "failed" || s === "throttled" ? "red" : s === "sent" ? "accent" : undefined) as "red" | "accent" | undefined;

/** メール通知の設定・送信の記録・予約の制限（先に取れる日数・同じ接続元からの件数） */
export default function NotifyTab({ onChanged }: { onChanged?: () => void }) {
  const [n, setN] = useState<NotifySettings | null | undefined>(undefined);   // undefined＝読み込み中、null＝読めない（migration 022 の前など）
  const [lim, setLim] = useState<BookingLimits>(DEFAULT_LIMITS);
  const [rows, setRows] = useState<OutboxRow[] | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    // migration 025 の前は、新しい列がない：その場合は、古い列だけで読む
    let a = await supabase.from("notify_settings").select(NOTIFY_COLS).eq("id", 1).maybeSingle<NotifySettings>();
    if (a.error) a = await supabase.from("notify_settings").select(NOTIFY_COLS_BASE).eq("id", 1).maybeSingle<NotifySettings>();
    setN(a.error || !a.data ? null : a.data);
    let b = await supabase.from("shop_settings").select(LIMIT_COLS).eq("id", 1).maybeSingle<BookingLimits>();
    if (b.error) b = await supabase.from("shop_settings").select(LIMIT_COLS_BASE).eq("id", 1).maybeSingle<BookingLimits>();
    if (!b.error && b.data) setLim({ ...DEFAULT_LIMITS, ...b.data });
    setRows(await fetchOutbox());
  }, []);
  useEffect(() => { load().catch(() => setN(null)); }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!n) return;
    setError(""); setInfo("");
    if (n.to_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(n.to_email.trim())) return setError("宛先のメールアドレスを確認してください。");
    if (n.function_url && !/^https:\/\/\S+$/.test(n.function_url.trim())) return setError("Edge Function の URL は https:// で始まる形で入れてください。");
    if (n.enabled && (!n.to_email || !n.function_url)) return setError("通知をオンにするには、宛先と Edge Function の URL を入れてください。");
    if (n.customer_mail_enabled && !n.function_url) return setError("お客さん向けの確認メールをオンにするには、Edge Function の URL を入れてください。");
    if (n.site_url !== undefined && !/^https:\/\/[^\s/]+$/.test(n.site_url.trim())) return setError("お店のサイトのアドレスは、https://… の形（最後に「/」なし）で入れてください。");
    setBusy(true);
    const a = await supabase.from("notify_settings").update({
      enabled: n.enabled, to_email: n.to_email?.trim() || null, from_email: n.from_email.trim(), subject_prefix: n.subject_prefix.trim(),
      max_per_hour: n.max_per_hour, function_url: n.function_url?.trim() || null, admin_url: n.admin_url.trim(),
      ...(n.customer_mail_enabled !== undefined ? { customer_mail_enabled: n.customer_mail_enabled, customer_mail_per_hour: n.customer_mail_per_hour, site_url: (n.site_url ?? "").trim() } : {}) }).eq("id", 1);
    const b = await supabase.from("shop_settings").update({ max_days_ahead: lim.max_days_ahead, ip_limit_hour: lim.ip_limit_hour, ip_limit_day: lim.ip_limit_day,
      ...(lim.cancel_deadline_min !== undefined ? { cancel_deadline_min: lim.cancel_deadline_min, cancel_try_hour: lim.cancel_try_hour } : {}) }).eq("id", 1);
    setBusy(false);
    if (a.error || b.error) return fail("設定の保存", (a.error ?? b.error)!);
    setInfo("保存しました。");
    onChanged?.();
  }
  async function testMail() {
    setError(""); setInfo(""); setBusy(true);
    const { error } = await supabase.rpc("mail_send_test");
    setBusy(false);
    if (error) return fail("テストメールの送信", error);
    setInfo("テストメールを送る手続きをしました。1〜2分後に、下の記録が「送信済み」になります（「状態を更新」を押すと、すぐ確認できます）。");
    await load();
  }
  async function refresh() {
    setError(""); setInfo(""); setBusy(true);
    const { error } = await supabase.rpc("mail_outbox_sweep");
    setBusy(false);
    if (error) return fail("再送の実行", error);
    await load(); onChanged?.();
  }
  async function retry(id: number) {
    setError(""); setInfo(""); setBusy(true);
    const { error } = await supabase.rpc("mail_outbox_retry", { p_id: id });
    setBusy(false);
    if (error) return fail("再送", error);
    await load(); onChanged?.();
  }
  const numLim = (k: keyof BookingLimits, label: string, hint: string) => (
    <Field label={label} hint={hint}>
      <input aria-label={label} type="number" min={1} inputMode="numeric" value={lim[k]} onChange={(e) => setLim({ ...lim, [k]: Number(e.target.value) })} className={`${inputCls} tabular-nums`} />
    </Field>
  );

  if (n === undefined) return <p className="px-4 py-6 text-sm text-neutral-500 md:px-0" role="status">読み込み中…</p>;
  if (n === null) {
    return (
      <div className="space-y-3 px-4 py-4 md:px-0">
        <SectionTitle>通知・予約の制限</SectionTitle>
        <Notice>通知の設定を読み込めませんでした（migration 022 がまだ実行されていないか、通信できません）。</Notice>
        <Button onClick={() => { setN(undefined); load().catch(() => setN(null)); }}>再読み込み</Button>
      </div>
    );
  }
  return (
    <div className="space-y-6 px-4 py-4 md:px-0">
      <SectionTitle>通知・予約の制限</SectionTitle>
      <form onSubmit={save} className="space-y-4 md:max-w-xl" aria-label="通知と制限の設定">
        <h3 className="font-bold">予約が入ったときのメール通知</h3>
        <p className="text-xs text-neutral-500">一般の予約画面から予約が入ったときだけ、メールで知らせます（管理画面から入れた予約・キャンセルでは送りません）。メールの送信に失敗しても、予約は必ず成功します。</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" aria-label="通知をオンにする" checked={n.enabled} onChange={(e) => setN({ ...n, enabled: e.target.checked })} className="size-5 accent-[#2f55c4]" />
          通知をオンにする
        </label>
        <Field label="宛先のメールアドレス" hint="最初は自分のアドレス（Resend に登録したもの）。あとで music@jujido319.com に切り替えます">
          <input aria-label="宛先" type="email" value={n.to_email ?? ""} maxLength={200} onChange={(e) => setN({ ...n, to_email: e.target.value })} className={inputCls} />
        </Field>
        <Field label="差出人" hint="最初は Resend の既定（onboarding@resend.dev）。ドメインの確認ができたら notify.jujido319.com のアドレスに切り替えます">
          <input aria-label="差出人" value={n.from_email} maxLength={200} onChange={(e) => setN({ ...n, from_email: e.target.value })} className={inputCls} />
        </Field>
        <Field label="件名の頭につける言葉" hint="テスト中は「[テスト]」。本番に切り替えるときは空にします">
          <input aria-label="件名の頭" value={n.subject_prefix} maxLength={30} onChange={(e) => setN({ ...n, subject_prefix: e.target.value })} className={inputCls} />
        </Field>
        <Field label="Edge Function の URL" hint="Supabase の Edge Functions（notify-reservation）の URL">
          <input aria-label="Edge Function の URL" value={n.function_url ?? ""} maxLength={300} placeholder="https://xxxx.supabase.co/functions/v1/notify-reservation" onChange={(e) => setN({ ...n, function_url: e.target.value })} className={inputCls} />
        </Field>
        <Field label="1時間に送るメールの上限（通）" hint="これを超えたら、メールは止めます（予約は通ります）。止めたときは、管理画面の上に知らせます">
          <input aria-label="1時間のメールの上限" type="number" min={1} max={1000} inputMode="numeric" value={n.max_per_hour} onChange={(e) => setN({ ...n, max_per_hour: Number(e.target.value) })} className={`${inputCls} tabular-nums`} />
        </Field>
        <Field label="メールに載せる管理画面のアドレス">
          <input aria-label="管理画面のアドレス" value={n.admin_url} maxLength={300} onChange={(e) => setN({ ...n, admin_url: e.target.value })} className={inputCls} />
        </Field>

        {n.customer_mail_enabled !== undefined && (
          <>
            <h3 className="pt-2 font-bold">お客さん向けの確認メール</h3>
            <p className="text-xs text-neutral-500">予約フォームの「メールアドレス（任意）」に入れたお客さんへ、予約の内容と、予約の確認・取り消しページへのリンクをメールでお送りします（1つの予約につき1通）。</p>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" aria-label="お客さん向けの確認メールをオンにする" checked={n.customer_mail_enabled} onChange={(e) => setN({ ...n, customer_mail_enabled: e.target.checked })} className="mt-0.5 size-5 shrink-0 accent-[#2f55c4]" />
              <span>お客さん向けの確認メールをオンにする<span className="block text-xs text-neutral-500">ドメインの確認（DNS の設定）が終わるまで、オフのままにしてください。オフの間は、メールは送らず、予約フォームにメールアドレスの欄も出ません。</span></span>
            </label>
            <Field label="お客さん向けメールの1時間の上限（通）" hint="これを超えたら、お客さん向けのメールは止めます（予約は通ります）。同じ接続元は1時間5通、同じ宛先は1日3通までです">
              <input aria-label="お客さん向けメールの1時間の上限" type="number" min={1} max={1000} inputMode="numeric" value={n.customer_mail_per_hour ?? 20} onChange={(e) => setN({ ...n, customer_mail_per_hour: Number(e.target.value) })} className={`${inputCls} tabular-nums`} />
            </Field>
            <Field label="お店のサイトのアドレス" hint="確認メールの「予約の確認・取り消しページ」のリンクに使います（最後に「/」は付けません）">
              <input aria-label="お店のサイトのアドレス" value={n.site_url ?? ""} maxLength={200} onChange={(e) => setN({ ...n, site_url: e.target.value })} className={inputCls} />
            </Field>
          </>
        )}

        <h3 className="pt-2 font-bold">いたずら対策（一般の予約の制限）</h3>
        {numLim("max_days_ahead", "先に取れる日数", "今日からこの日数先までしか予約できません（既定 60日）")}
        {numLim("ip_limit_hour", "同じ接続元から、1時間に取れる件数", "学校の Wi-Fi など、同じ接続元を共有していることがあるので、やや緩めです（既定 10件）")}
        {numLim("ip_limit_day", "同じ接続元から、1日に取れる件数", "既定 20件")}
        {lim.cancel_deadline_min !== undefined && (
          <>
            <h3 className="pt-2 font-bold">お客さんによる取り消し</h3>
            <Field label="取り消せる期限（利用開始の何分前まで）" hint="120＝利用開始の2時間前まで（既定）。0＝利用開始までいつでも。-1＝お客さんは取り消せない（予約完了の画面にも、予約の確認・取り消しページのリンクを出しません。予約フォームには「取り消しができません」と案内します）。期限を過ぎると、「お店にご連絡ください」と公式LINEを案内します">
              <input aria-label="取り消せる期限" type="number" min={-1} max={43200} inputMode="numeric" value={lim.cancel_deadline_min} onChange={(e) => setLim({ ...lim, cancel_deadline_min: Number(e.target.value) })} className={`${inputCls} tabular-nums`} />
            </Field>
            {numLim("cancel_try_hour", "同じ接続元から、取り消しの確認に失敗できる回数（1時間）", "コードの総当たりを防ぐための上限です。コードを正しく使っていれば、失敗しません（既定 10回）")}
          </>
        )}

        {error && <Notice>{error}</Notice>}
        {info && <Notice tone="info">{info}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={busy}>保存</Button>
          <Button disabled={busy} onClick={testMail}>テストメールを送る</Button>
        </div>
      </form>

      <section className="space-y-2" aria-label="メールの記録">
        <div className="flex items-center gap-2">
          <h3 className="font-bold">最近のメールの記録</h3>
          <Button className="ml-auto h-9" disabled={busy} onClick={refresh}>状態を更新</Button>
        </div>
        {rows === null && <Notice>記録を読み込めませんでした。</Notice>}
        {rows && !rows.length && <p className="text-sm text-neutral-500">まだ記録はありません</p>}
        {rows && rows.length > 0 && (
          <ul className="divide-y divide-neutral-200 border-y border-neutral-200" aria-label="メールの記録の一覧">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 py-2.5 text-sm" data-outbox={r.id} data-status={r.status}>
                <Badge tone={ST_TONE(r.status)}>{STATUS_LABEL[r.status] ?? r.status}</Badge>
                {r.kind && r.kind !== "admin_new" && <Badge>{KIND_LABEL[r.kind] ?? r.kind}</Badge>}
                <span className="text-xs text-neutral-500 tabular-nums">{fmtStamp(r.created_at)}</span>
                <span className="min-w-0 flex-1 truncate">{r.payload?.date ? `${r.payload.date.slice(5).replace("-", "/")} ${r.payload.start ?? ""}〜${r.payload.end ?? ""} ${r.payload.room ?? ""} ` : ""}{r.payload?.name ?? ""}</span>
                {(r.status === "failed" || r.status === "throttled") && <Button className="h-8 px-3" disabled={busy} onClick={() => retry(r.id)}>再送</Button>}
                {r.error && <p className="w-full text-xs text-red-700">{r.error}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
