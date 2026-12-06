"use client";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { fmtDate, fromISO } from "@/lib/date";
import { fmtMin } from "@/lib/types";
import { MY_BOOKINGS_EVENT, loadMyBookings, removeMyBooking, type MyBooking } from "@/lib/myBookings";
import BottomSheet from "@/components/BottomSheet";
import { NotFoundNotice } from "@/components/CancelClient";

const label = (b: MyBooking) => {
  const s = fromISO(b.start_at), e = fromISO(b.end_at);
  return `${fmtDate(s.date)} ${fmtMin(s.min)}〜${fmtMin(e.min)} ${b.room}　${b.people}人`;
};

/** 「あなたの予約」：この端末に覚えた、これからの予約（「この端末に覚える」にチェックを入れて予約したものだけ）。各行から取り消せる */
export default function MyBookings({ onCancelled }: { onCancelled?: () => void }) {
  const [list, setList] = useState<MyBooking[]>([]);
  const [target, setTarget] = useState<MyBooking | null>(null);
  const [phase, setPhase] = useState<"ask" | "busy" | "notfound" | "limit" | "error">("ask");
  const [msg, setMsg] = useState("");
  const [done, setDone] = useState("");
  const reload = useCallback(() => setList(loadMyBookings()), []);
  useEffect(() => {
    reload();
    window.addEventListener(MY_BOOKINGS_EVENT, reload);
    window.addEventListener("storage", reload);
    return () => { window.removeEventListener(MY_BOOKINGS_EVENT, reload); window.removeEventListener("storage", reload); };
  }, [reload]);

  async function cancel() {
    if (!target) return;
    setPhase("busy");
    const { data, error } = await supabase.rpc("public_cancel_by_token", { p_token: target.code });
    if (error) {
      if (error.code === "P0001") { setMsg(error.message); return setPhase("limit"); }
      return setPhase("error");
    }
    if (data === true) {
      removeMyBooking(target.code);
      setDone(`${label(target)} の予約を取り消しました。`);
      setTarget(null); setPhase("ask");
      onCancelled?.();
      return;
    }
    setPhase("notfound");
  }

  return (
    <>
      {done && <p className="mx-4 mb-3 border-l-2 border-accent bg-accent-soft px-3 py-2 text-sm md:mx-0" role="status" data-testid="my-done">{done}</p>}
      {list.length > 0 && (
        <section aria-label="あなたの予約" data-testid="my-bookings" className="mx-4 mb-3 border border-neutral-200 md:mx-0">
          <h2 className="px-3 pt-2 text-sm font-bold">あなたの予約</h2>
          <ul className="divide-y divide-neutral-200">
            {list.map((b) => (
              <li key={b.code} className="flex items-center gap-3 px-3 py-2.5" data-mybooking>
                <span className="min-w-0 flex-1 text-sm tabular-nums">{label(b)}
                  <a href={`/cancel#${b.code}`} target="_blank" rel="noopener noreferrer" data-testid="my-page-link" className="ml-2 inline-block text-xs font-semibold text-accent underline underline-offset-4">予約の確認・取り消しページ</a>
                </span>
                <button type="button" onClick={() => { setDone(""); setTarget(b); setPhase("ask"); }}
                  className="h-10 shrink-0 rounded-sm border border-red-300 px-3 text-sm font-semibold text-red-700 active:bg-red-50">取り消す</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {target && (
        <BottomSheet onClose={() => setTarget(null)} label="予約の取り消し">
          <div className="space-y-4 pt-1" data-testid="my-confirm">
            <h2 className="text-xl font-bold">予約の取り消し</h2>
            {(phase === "ask" || phase === "busy") && (
              <>
                <p className="text-base leading-relaxed">{label(target)} の予約を取り消しますか？取り消すと、元に戻せません。</p>
                <div className="flex gap-2">
                  <button type="button" disabled={phase === "busy"} onClick={cancel} data-testid="my-go"
                    className="h-12 flex-1 rounded-sm border border-red-700 bg-red-700 text-base font-semibold text-white disabled:opacity-60">{phase === "busy" ? "取り消し中…" : "取り消す"}</button>
                  <button type="button" disabled={phase === "busy"} onClick={() => setTarget(null)} className="h-12 flex-1 rounded-sm border border-neutral-300 text-base font-semibold">やめる</button>
                </div>
              </>
            )}
            {phase === "notfound" && <><NotFoundNotice /><button type="button" onClick={() => setTarget(null)} className="h-11 w-full rounded-sm border border-neutral-300 text-sm font-semibold">閉じる</button></>}
            {phase === "limit" && <p className="border-l-2 border-red-600 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">{msg}</p>}
            {phase === "error" && <p className="border-l-2 border-red-600 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">通信できませんでした。通信状況を確認して、もう一度お試しください。</p>}
          </div>
        </BottomSheet>
      )}
    </>
  );
}
