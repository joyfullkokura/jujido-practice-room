"use client";
// 一般の予約画面の一番上のお知らせ。5秒ごとにふわっと切り替わる／右の点・「›」で手動で送れる／1本だけなら固定／0本・読み込み失敗なら何も出さない
// 文は文字だけで表示する（HTML は通さない）。リンク先は https:// のものだけ
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { safeLink, type NoticeRow } from "@/lib/notices";

export const NOTICE_INTERVAL = 5000;

export default function NoticeBanner() {
  const [list, setList] = useState<NoticeRow[]>([]);
  const [i, setI] = useState(0);
  useEffect(() => {
    let live = true;
    supabase.from("notices").select("id, body, link_url, sort_order, active, created_at").eq("active", true).order("sort_order").order("id")
      .then(({ data, error }) => { if (live && !error) setList((data as NoticeRow[]) ?? []); }, () => {});
    return () => { live = false; };
  }, []);
  const n = list.length;
  // 5秒ごとに次へ（手動で送ったら、そこから5秒数え直す）
  useEffect(() => {
    if (n < 2) return;
    const t = setTimeout(() => setI((x) => (x + 1) % n), NOTICE_INTERVAL);
    return () => clearTimeout(t);
  }, [n, i]);
  if (!n) return null;
  const cur = list[Math.min(i, n - 1)];
  const href = safeLink(cur.link_url);
  const text = <span className="min-w-0 flex-1 text-sm font-semibold leading-snug text-neutral-900">{cur.body}</span>;
  return (
    <section aria-label="お知らせ" data-testid="notice-banner" className="sticky top-0 z-30 border-b border-accent/30 bg-accent-soft">
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2 md:px-8">
        <div key={cur.id} className="notice-fade flex min-w-0 flex-1 items-center" aria-live={n > 1 ? "off" : undefined} data-testid="notice-text">
          {href
            ? <a href={href} target="_blank" rel="noopener noreferrer" className="flex min-w-0 flex-1 items-center underline decoration-neutral-400 underline-offset-4">{text}</a>
            : text}
        </div>
        {n > 1 && (
          <div className="flex shrink-0 items-center" data-testid="notice-dots">
            {list.map((x, k) => (
              <button key={x.id} type="button" aria-label={`お知らせ ${k + 1}／${n}`} aria-current={k === i ? "true" : undefined} onClick={() => setI(k)}
                className="flex size-6 items-center justify-center"><i className={`block rounded-full ${k === i ? "size-2 bg-accent" : "size-1.5 bg-neutral-400"}`} /></button>
            ))}
            <button type="button" aria-label="次のお知らせ" onClick={() => setI((i + 1) % n)} className="flex size-6 items-center justify-center text-base leading-none text-neutral-600">›</button>
          </div>
        )}
      </div>
    </section>
  );
}
