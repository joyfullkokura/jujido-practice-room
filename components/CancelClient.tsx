"use client";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { fmtDate, fromISO } from "@/lib/date";
import { fmtLen, fmtMin } from "@/lib/types";
import { LINE_ADD_URL, lineHref } from "@/lib/shop";
import { CODE_RE, removeMyBooking } from "@/lib/myBookings";

type Found = { room_name: string; start_at: string; end_at: string; people: number; deadline: string };

/** 見つからない・取り消せないときの案内（理由は区別しない）。お店への連絡は、公式LINEで */
export function NotFoundNotice() {
  const href = lineHref(LINE_ADD_URL);
  return (
    <div className="space-y-3 border-l-2 border-neutral-400 bg-neutral-50 px-4 py-3" data-testid="cancel-notfound">
      <p className="font-semibold">この予約は、見つかりません、または取り消せません。</p>
      <p className="text-sm text-neutral-700">この予約は、お店にご連絡ください。</p>
      {href && <a href={href} target="_blank" rel="noopener noreferrer" data-testid="cancel-line"
        className="flex h-12 items-center justify-center rounded-sm border border-accent bg-accent text-base font-semibold text-white">公式LINE 友だち追加</a>}
    </div>
  );
}

const deadlineText = (iso: string) => { const d = fromISO(iso); return `${fmtDate(d.date)} ${fmtMin(d.min)}`; };

/** 取り消しのページ（/cancel#コード）。コードは「#」より後ろにあり、サーバーには送られない */
export default function CancelClient() {
  const [phase, setPhase] = useState<"loading" | "ready" | "confirm" | "busy" | "done" | "notfound" | "limit" | "error">("loading");
  const [info, setInfo] = useState<Found | null>(null);
  const [msg, setMsg] = useState("");
  const [code, setCode] = useState("");

  const lookup = useCallback(async () => {
    const c = decodeURIComponent(window.location.hash.replace(/^#/, ""));
    setCode(c);
    if (!CODE_RE.test(c)) return setPhase("notfound");
    setPhase("loading");
    const { data, error } = await supabase.rpc("public_reservation_by_token", { p_token: c });
    if (error) {
      if (error.code === "P0001") { setMsg(error.message); return setPhase("limit"); }
      return setPhase("error");
    }
    const row = (data as Found[] | null)?.[0];
    if (!row) return setPhase("notfound");
    setInfo(row); setPhase("ready");
  }, []);
  useEffect(() => { lookup().catch(() => setPhase("error")); }, [lookup]);

  async function cancel() {
    setPhase("busy");
    const { data, error } = await supabase.rpc("public_cancel_by_token", { p_token: code });
    if (error) {
      if (error.code === "P0001") { setMsg(error.message); return setPhase("limit"); }
      return setPhase("error");
    }
    if (data === true) { removeMyBooking(code); return setPhase("done"); }
    setPhase("notfound");
  }

  const s = info ? fromISO(info.start_at) : null, e = info ? fromISO(info.end_at) : null;
  return (
    <main className="mx-auto min-h-dvh max-w-md px-4 py-8">
      <p className="text-xs text-neutral-500">十字堂楽器店</p>
      <h1 className="text-xl font-bold">予約の確認・取り消しページ</h1>
      <div className="mt-5 space-y-4" aria-live="polite">
        {phase === "loading" && <p className="text-sm text-neutral-500" role="status">確認しています…</p>}
        {(phase === "ready" || phase === "confirm" || phase === "busy") && info && s && e && (
          <>
            <dl className="divide-y divide-neutral-200 border-y border-neutral-200 text-[17px]" data-testid="cancel-summary">
              <div className="flex py-3"><dt className="w-20 shrink-0 text-sm text-neutral-500">日付</dt><dd className="font-medium">{fmtDate(s.date)}</dd></div>
              <div className="flex py-3"><dt className="w-20 shrink-0 text-sm text-neutral-500">時間</dt><dd className="font-medium tabular-nums">{fmtMin(s.min)}〜{fmtMin(e.min)}（{fmtLen(e.min - s.min)}）</dd></div>
              <div className="flex py-3"><dt className="w-20 shrink-0 text-sm text-neutral-500">部屋</dt><dd className="font-medium">{info.room_name}</dd></div>
              <div className="flex py-3"><dt className="w-20 shrink-0 text-sm text-neutral-500">人数</dt><dd className="font-medium">{info.people}人</dd></div>
            </dl>
            <p className="text-sm text-neutral-600">取り消せる期限：{deadlineText(info.deadline)} まで</p>
            {phase === "ready" && (
              <button type="button" onClick={() => setPhase("confirm")} data-testid="cancel-start"
                className="h-12 w-full rounded-sm border border-red-300 bg-white text-base font-semibold text-red-700 active:bg-red-50">この予約を取り消す</button>
            )}
            {phase !== "ready" && (
              <div className="space-y-3 border border-red-300 p-4" role="alertdialog" aria-label="取り消しの確認" data-testid="cancel-confirm">
                <p className="font-semibold">本当に、この予約を取り消しますか？取り消すと、元に戻せません。</p>
                <div className="flex gap-2">
                  <button type="button" disabled={phase === "busy"} onClick={cancel} data-testid="cancel-go"
                    className="h-12 flex-1 rounded-sm border border-red-700 bg-red-700 text-base font-semibold text-white disabled:opacity-60">{phase === "busy" ? "取り消し中…" : "取り消す"}</button>
                  <button type="button" disabled={phase === "busy"} onClick={() => setPhase("ready")}
                    className="h-12 flex-1 rounded-sm border border-neutral-300 text-base font-semibold">やめる</button>
                </div>
              </div>
            )}
          </>
        )}
        {phase === "done" && (
          <div className="space-y-3 border-l-2 border-accent bg-accent-soft px-4 py-3" role="status" data-testid="cancel-done">
            <p className="font-semibold">予約を取り消しました。</p>
            <a href="/" className="block text-sm font-semibold text-accent underline underline-offset-4">予約の画面にもどる</a>
          </div>
        )}
        {phase === "notfound" && <NotFoundNotice />}
        {phase === "limit" && <p className="border-l-2 border-red-600 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert" data-testid="cancel-limit">{msg}</p>}
        {phase === "error" && (
          <div className="space-y-3">
            <p className="border-l-2 border-red-600 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">通信できませんでした。通信状況を確認して、もう一度お試しください。</p>
            <button type="button" onClick={() => lookup().catch(() => setPhase("error"))} className="h-11 rounded-sm border border-neutral-300 px-4 text-sm font-semibold">もう一度確認する</button>
          </div>
        )}
      </div>
    </main>
  );
}
