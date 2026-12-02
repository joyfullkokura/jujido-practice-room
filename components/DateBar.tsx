"use client";
import { useEffect } from "react";
import { addDays, fmtDate, weekday, WEEKDAYS, yearNum } from "@/lib/date";
import { Button } from "@/components/ui";

/** 帯に出す7日：今日から7日分。選んだ日が外にあるときは、選んだ日が真ん中になるようにずらす（min より前は出さない） */
export function stripOf(date: string, today: string, min?: string): string[] {
  let first = date >= today && date <= addDays(today, 6) ? today : addDays(date, -3);
  if (min && first < min) first = min;
  return Array.from({ length: 7 }, (_, i) => addDays(first, i));
}

/** 矢印キー（← →）で前の日・次の日、T で今日。入力欄・選択欄・シートが開いているときは動かさない */
function useDayKeys(onPrev: (() => void) | null, onNext: () => void, onToday: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === "ArrowLeft" && onPrev) { e.preventDefault(); onPrev(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); onNext(); }
      else if (e.key === "t" || e.key === "T") { e.preventDefault(); onToday(); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onPrev, onNext, onToday]);
}

/**
 * 「いま何日を開いているか」をはっきり見せる：日付を大きく（今日なら「今日」の印・定休日の印）、前の日／次の日／今日／日付の入力、
 * 7日分の日付の帯（開いている日を強調、定休日は「休」、管理画面では予約の件数）。一般の画面と管理画面で共通
 */
export default function DateBar({ date, today, onChange, min, closedOf, counts, children }: {
  date: string; today: string; onChange: (d: string) => void;
  /** これより前の日は選べない（一般の画面は今日） */
  min?: string;
  /** その日が定休日か */
  closedOf: (d: string) => boolean;
  /** 日ごとの予約の件数（管理画面だけ） */
  counts?: Record<string, number>;
  /** 日付の行に並べる追加の部品（管理画面の「新規予約」など） */
  children?: React.ReactNode;
}) {
  const days = stripOf(date, today, min);
  const prev = !min || date > min ? () => onChange(addDays(date, -1)) : null;
  const next = () => onChange(addDays(date, 1));
  useDayKeys(prev, next, () => onChange(today));
  const closed = closedOf(date);
  return (
    <div className="px-4 pt-3 pb-2 md:px-0" data-testid="date-bar">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="text-2xl font-bold tabular-nums" aria-live="polite" data-testid="date-label">
          {yearNum(date) !== yearNum(today) && `${yearNum(date)}年`}{fmtDate(date)}
        </h2>
        {date === today && <span className="rounded-xs bg-accent-soft px-1.5 py-0.5 text-xs font-semibold text-accent">今日</span>}
        {closed && <span className="text-sm font-semibold text-red-700">定休日</span>}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input type="date" value={date} min={min} onChange={(e) => e.target.value && onChange(e.target.value)} aria-label="日付"
          className="h-11 max-w-44 rounded-sm border border-neutral-300 bg-white px-3 text-base tabular-nums outline-none focus:border-accent focus:ring-1 focus:ring-accent" />
        <Button className="h-11" onClick={() => onChange(today)}>今日</Button>
        <div className="flex">
          <Button className="size-11 rounded-r-none px-0" aria-label="前の日" disabled={!prev} onClick={() => prev?.()}>‹</Button>
          <Button className="-ml-px size-11 rounded-l-none px-0" aria-label="次の日" onClick={next}>›</Button>
        </div>
        {children}
      </div>

      <div role="group" aria-label="7日分の帯" className="mt-3 grid grid-cols-7 gap-1">
        {days.map((d) => {
          const sel = d === date, wd = weekday(d), isClosed = closedOf(d), n = counts?.[d];
          return (
            <button key={d} type="button" data-date={d} aria-pressed={sel} aria-label={fmtDate(d)} onClick={() => onChange(d)}
              className={`flex h-14 min-w-0 flex-col items-center justify-center rounded-sm border text-center ${sel ? "border-accent bg-accent-soft font-bold text-accent" : "border-neutral-200 bg-white text-neutral-700 active:bg-neutral-100"}`}>
              <span className="text-[11px] leading-none">{WEEKDAYS[wd]}</span>
              <span className="mt-1 text-base leading-none tabular-nums">{Number(d.slice(8, 10))}</span>
              <span className={`mt-0.5 h-3 text-[10px] leading-3 tabular-nums ${isClosed ? "text-red-700" : "text-neutral-500"}`}>{isClosed ? "休" : n ? `${n}件` : ""}</span>
            </button>
          );
        })}
      </div>
      <p className="mt-2 hidden text-xs text-neutral-500 [@media(hover:hover)]:block">← → キーで前の日・次の日、T で今日に移ります。</p>
    </div>
  );
}
