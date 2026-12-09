"use client";
// 予約フォームの「時間」の帯：タップした空きの時間だけを拡大した横の帯。両端のつまみで開始・終了を15分刻みで動かす。
// 動かせる範囲（最短30分・最長3時間・空きの中）の外へは動かせない。指・マウスは pointer events、キーボードは左右キーで15分ずつ。
import { useEffect, useRef, useState } from "react";
import { fmtLen, fmtMin } from "@/lib/types";
import { STEP, axisFor, handleBounds, snapMin, type Busy } from "@/lib/slots";

const HIT = 44;   // つまみの触れる範囲（px）

export default function TimeSlider({ busy, range, start, end, onChange }: {
  busy: Busy[]; range: { open: number; close: number }; start: number; end: number; onChange: (start: number, end: number) => void;
}) {
  const b = handleBounds(busy, start, end, range);
  const [axis, setAxis] = useState(() => axisFor(b.lo, b.hi, start, end));
  useEffect(() => {
    // 空きの時間帯が変わったとき・選択式の時刻や「＋」で帯の外へ出たときだけ、見せる範囲を取り直す（つまみを動かしている間は動かさない）
    if (start < axis.a || end > axis.z || axis.a < b.lo || axis.z > b.hi) setAxis(axisFor(b.lo, b.hi, start, end));
  }, [b.lo, b.hi, start, end, axis.a, axis.z]);
  const { a, z } = axis;
  const track = useRef<HTMLDivElement>(null);
  const cur = useRef({ start, end, b, a, z, onChange });
  cur.current = { start, end, b, a, z, onChange };
  const pct = (m: number) => `${((Math.min(z, Math.max(a, m)) - a) / (z - a)) * 100}%`;

  /** 指・マウスの位置から時刻（15分に吸い付く）。動かせる範囲に収める */
  const minuteAt = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    return snapMin(cur.current.a, cur.current.z, (clientX - r.left) / r.width);
  };
  const set = (which: "start" | "end", m: number) => {
    const c = cur.current;
    if (which === "start") { const s = Math.min(c.b.sMax, Math.max(c.b.sMin, c.a, m)); if (s !== c.start) c.onChange(s, c.end); }
    else { const e = Math.max(c.b.eMin, Math.min(c.b.eMax, c.z, m)); if (e !== c.end) c.onChange(c.start, e); }
  };
  const drag = (which: "start" | "end") => ({
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => { e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault(); },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) set(which, minuteAt(e.clientX)); },
    onKeyDown: (e: React.KeyboardEvent) => {
      const d = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -STEP : e.key === "ArrowRight" || e.key === "ArrowUp" ? STEP : 0;
      if (!d) return;
      e.preventDefault();
      set(which, (which === "start" ? cur.current.start : cur.current.end) + d);
    },
  });

  const hours: number[] = [];
  for (let m = Math.ceil(a / 60) * 60; m <= z; m += 60) hours.push(m);
  const handle = (which: "start" | "end") => {
    const isS = which === "start", m = isS ? start : end;
    return (
      <div role="slider" tabIndex={0} aria-label={isS ? "開始のつまみ" : "終了のつまみ"} aria-orientation="horizontal"
        aria-valuemin={isS ? Math.max(b.sMin, a) : b.eMin} aria-valuemax={isS ? b.sMax : Math.min(b.eMax, z)} aria-valuenow={m} aria-valuetext={`${isS ? "開始" : "終了"} ${fmtMin(m)}`}
        data-slider-handle={which} data-no-sheet-drag
        {...drag(which)}
        className={`absolute top-1/2 flex -translate-y-1/2 cursor-ew-resize touch-none items-center outline-none focus-visible:[&>i]:ring-2 focus-visible:[&>i]:ring-accent ${isS ? "justify-end" : "justify-start"}`}
        style={{ left: pct(m), width: HIT, height: HIT + 8, marginLeft: isS ? -HIT : 0 }}>
        <i className="block h-9 w-3.5 rounded-sm border-2 border-[#1fa35c] bg-white" style={{ margin: isS ? "0 -7px 0 0" : "0 0 0 -7px" }} />
      </div>
    );
  };

  return (
    <div className="select-none px-11 pt-1" data-testid="time-slider" data-no-sheet-drag>
      {/* 選んだ長さ（例：1時間30分）を帯の上に */}
      <div className="relative h-6" aria-hidden>
        <span data-testid="slider-len" className="absolute -translate-x-1/2 whitespace-nowrap text-sm font-bold tabular-nums text-[#168a4a]"
          style={{ left: `calc(${pct(start)} / 2 + ${pct(end)} / 2)` }}>{fmtLen(end - start)}</span>
      </div>
      <div ref={track} className="relative h-12 rounded-[8px] bg-[rgba(31,163,92,0.14)]" data-testid="slider-track" data-axis={`${a}-${z}`}
        style={{ backgroundImage: "linear-gradient(to right, rgba(0,0,0,0.10) 1px, transparent 1px)", backgroundSize: `${(STEP / (z - a)) * 100}% 100%` }}>
        {hours.map((m) => <i key={m} aria-hidden className="absolute inset-y-0 w-px bg-black/30" style={{ left: pct(m) }} />)}
        {/* 選んだ範囲 */}
        <div className="absolute inset-y-0 rounded-[8px] bg-[#1fa35c]" data-testid="slider-fill" style={{ left: pct(start), width: `calc(${pct(end)} - ${pct(start)})` }} />
        {handle("start")}
        {handle("end")}
      </div>
      {/* 1時間ごとの時刻の目盛り */}
      <div className="relative h-5" aria-hidden>
        {hours.map((m) => <span key={m} className="absolute -translate-x-1/2 pt-1 text-[11px] tabular-nums text-neutral-500" style={{ left: pct(m) }}>{fmtMin(m)}</span>)}
      </div>
    </div>
  );
}
