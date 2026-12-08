"use client";
// 断られたとき（DB が拒否したとき）・保存や移動や登録が失敗したときの知らせ。画面の真ん中のポップアップ（押すまで消えない）。
// どの画面からも fail("登録", error) と呼ぶだけ。FailHost は管理画面の根に1つだけ置く。
// 駐車場の警告（9台超）のような「止めない注意」には使わない（黄色い帯のまま）。入力の不備（必須が空など）も、画面の中の帯のまま。
import { useEffect, useRef, useState } from "react";
import { explain } from "@/lib/admin";

type Fail = { what: string; reason: string };
const listeners = new Set<(f: Fail) => void>();

/** what：何ができなかったか（「登録」「移動」「保存」など。「◯◯できませんでした」の◯◯）。message：explain() の文の代わりに出す文 */
export function fail(what: string, error: { code?: string; message: string } | null, message?: string) {
  if (!error) return;
  const f = { what, reason: message ?? explain(error) };
  listeners.forEach((l) => l(f));
}

export function FailHost() {
  const [f, setF] = useState<Fail | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    const on = (x: Fail) => { opener.current = document.activeElement; setF(x); };
    listeners.add(on);
    return () => { listeners.delete(on); };
  }, []);
  useEffect(() => {
    if (!f) return;
    btn.current?.focus();
    // Esc で閉じる。後ろの画面（シートなど）の Esc には渡さない
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopImmediatePropagation(); e.preventDefault(); setF(null); }
      else if (e.key === "Tab") { e.preventDefault(); btn.current?.focus(); }   // 後ろの操作へは移れない（ボタンは1つだけ）
    };
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("keydown", key, true); (opener.current as HTMLElement | null)?.focus?.(); };
  }, [f]);
  if (!f) return null;
  return (
    <div data-testid="fail-backdrop" className="fixed inset-0 z-[300] flex items-center justify-center bg-black/60 px-4">
      <div role="alertdialog" aria-modal="true" aria-labelledby="fail-title" aria-describedby="fail-reason"
        className="w-full max-w-sm rounded-xs border border-neutral-300 border-t-4 border-t-red-600 bg-white p-5">
        <div className="flex items-start gap-3">
          <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-red-600 text-lg font-bold leading-none text-white">×</span>
          <div className="min-w-0">
            <h2 id="fail-title" className="text-lg font-bold text-red-800">{f.what}できませんでした</h2>
            <p id="fail-reason" className="mt-2 text-sm leading-relaxed text-neutral-800">{f.reason}</p>
          </div>
        </div>
        <button ref={btn} type="button" onClick={() => setF(null)}
          className="mt-5 h-11 w-full rounded-xs border border-neutral-400 bg-white text-sm font-semibold text-neutral-900 hover:bg-neutral-50">閉じる</button>
      </div>
    </div>
  );
}
