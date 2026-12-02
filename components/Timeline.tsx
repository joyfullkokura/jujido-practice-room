"use client";
import { useEffect, useRef, useState } from "react";
import { fmtMin, tint } from "@/lib/types";
import { pickRange, snap, tapPick, type Span } from "@/lib/timeline";

/** 1本の予約ブロック */
export type TLItem = Span & { id: number; color: string; tentative: boolean; used: boolean; title: string; sub: string };
export type TLRow = {
  id: number; name: string; note?: string; badge?: string;
  items: TLItem[];
  /** 予約不可枠・メンテナンス（斜線＋理由） */
  closed: (Span & { label?: string })[];
  /** そのほか選べない時間（過ぎた時間など。灰色） */
  unavailable?: Span[];
};

/** 範囲の選び方。管理画面は既定（ほかの予約にかからなければ自由）、一般の画面は 30分〜3時間・営業時間内などのルールを渡す */
export type PickRules = {
  /** ドラッグ中：押した枠 anchor から今の枠 cur まで */
  drag: (row: TLRow, anchor: number, cur: number) => Span | null;
  /** タップ・クリック */
  tap: (row: TLRow, at: number) => Span | null;
  /** ドラッグを離したときに整える（短すぎる範囲を広げるなど） */
  settle?: (row: TLRow, span: Span) => Span | null;
};

const QW = 20;            // 15分あたりの幅(px)
const PX = QW / 15;       // 1分あたり

/**
 * 予約表：横＝時間、縦＝部屋（管理画面と一般の予約画面で共通）。部屋名の列は左に固定。
 * 空いているところをクリック（タップ）で範囲を選ぶ。PC はマウスでドラッグもできる。
 * 予約ブロックは onItem があれば押せる（管理画面は編集、一般の画面は押せない）。
 */
export default function Timeline({ rows, range, hours, now, selection, onPick, onItem, onRoomTap, rules, scrollTo, topRow, pullNext }: {
  rows: TLRow[];
  range: { open: number; close: number };
  /** その日の営業時間（外側は灰色。管理者は営業時間外も登録できる）。null は休業日 */
  hours: { open: number; close: number } | null;
  /** 今日なら現在の分 */
  now: number | null;
  selection: (Span & { roomId: number }) | null;
  onPick: (roomId: number, span: Span) => void;
  onItem?: (id: number) => void;
  /** 指定すると、部屋の名前を押せる（写真・説明のシートを開く用） */
  onRoomTap?: (roomId: number) => void;
  /**
   * 指（タッチ）で、予約表を右端まで送ったあと、さらに左へ引っぱって離すと次の日へ（label は「12/4」など）。
   * 前の日は iPhone の戻るジェスチャーとぶつかるので、ボタン・日付の帯で切り替える
   */
  pullNext?: { label: string; onGo: () => void };
  rules?: PickRules;
  /** key が変わったとき（日付を変えたときなど）、minute の少し手前まで横スクロールする */
  scrollTo?: { key: string; minute: number };
  /** 部屋の行の上に置く特別な行（管理画面の「一般来店」）。選択はできない。render は分→x座標の変換（px/分・開始の分）を受け取る */
  topRow?: { label: string; note?: string; height: number; render: (g: { open: number; px: number }) => React.ReactNode;
    /** 指定すると、行の空いているところをタップ（15分単位）・ドラッグ（範囲）で呼ばれる。既存の印・帯を押したときは呼ばれない */
    onPick?: (span: Span) => void };
}) {
  const { open, close } = range;
  const width = (close - open) * PX;
  const hoursList: number[] = [];
  for (let m = open; m < close; m += 60) hoursList.push(m);

  const [drag, setDrag] = useState<{ roomId: number; span: Span } | null>(null);
  const g = useRef<{ roomId: number; anchor: number; x: number; y: number; type: string; moved: boolean } | null>(null);
  const tapOk = useRef(false);

  const minuteAt = (el: HTMLElement, clientX: number) =>
    Math.min(close - 15, Math.max(open, snap(open + (clientX - el.getBoundingClientRect().left) / PX)));
  const blocksOf = (row: TLRow): Span[] => [...row.items, ...row.closed, ...(row.unavailable ?? [])];
  const rulesOf: PickRules = rules ?? {
    drag: (row, a, c) => pickRange(blocksOf(row), a, c, open, close),
    tap: (row, at) => tapPick(blocksOf(row), at, open, close),
  };

  // 今の時刻付近（または指定の時刻）まで自動で横スクロール
  const boxRef = useRef<HTMLDivElement>(null);
  const [pull, setPull] = useState(0);   // 引っぱっている量（px。0＝引っぱっていない）
  const pullRef = useRef(pullNext);
  pullRef.current = pullNext;
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const DEAD = 24, GO = 72;   // 24px までは何も出さない（誤作動を避ける）。72px 以上で離すと切り替わる
    let st: { x: number; y: number; state: "wait" | "pull" | "off" } | null = null;
    const atEnd = () => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
    const start = (e: TouchEvent) => {
      // 指を置いた時点で、すでに右端まで来ているときだけ数える（途中から勢いよく送って端に着いたときは、次の日に行かない）
      st = e.touches.length === 1 && pullRef.current && atEnd() && !document.querySelector('[role="dialog"]')
        ? { x: e.touches[0].clientX, y: e.touches[0].clientY, state: "wait" } : null;
    };
    const move = (e: TouchEvent) => {
      if (!st || st.state === "off") return;
      const dx = st.x - e.touches[0].clientX, dy = Math.abs(st.y - e.touches[0].clientY);
      if (st.state === "wait") {
        if (Math.abs(dx) + dy < 8) return;
        if (dx > 0 && dx >= dy * 2) st.state = "pull"; else { st.state = "off"; return; }   // 横向きがはっきりしているときだけ（縦スクロール・右へ戻す動きは無視）
      }
      if (!atEnd()) { st.state = "off"; setPull(0); return; }
      setPull(Math.max(0, dx));
    };
    const end = (e: TouchEvent) => {
      const s = st; st = null;
      if (!s || s.state !== "pull") { setPull(0); return; }
      const x = e.changedTouches[0]?.clientX ?? s.x;
      const dx = s.x - x;
      setPull(0);
      if (e.type === "touchend" && dx >= GO) pullRef.current?.onGo();
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", end, { passive: true });
    el.addEventListener("touchcancel", end, { passive: true });
    return () => { el.removeEventListener("touchstart", start); el.removeEventListener("touchmove", move); el.removeEventListener("touchend", end); el.removeEventListener("touchcancel", end); };
  }, []);
  const scrollKey = scrollTo ? `${scrollTo.key}` : "";
  useEffect(() => {
    const el = boxRef.current;
    if (!el || !scrollTo) return;
    el.scrollLeft = Math.max(0, (scrollTo.minute - open) * PX - 48);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey, open]);

  // 一番上の特別な行：部屋とは別の id。タップは15分1コマ、ドラッグはその範囲（ほかの予約との重なりは見ない）
  const TOP = -1;
  const topRowObj: TLRow = { id: TOP, name: "", items: [], closed: [] };
  const TR: PickRules = {
    drag: (_r, a, c) => ({ start: Math.min(a, c), end: Math.min(close, Math.max(a, c) + 15) }),
    tap: (_r, at) => ({ start: at, end: Math.min(close, at + 15) }),
  };
  const down = (row: TLRow, R: PickRules = rulesOf) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.button !== 0) return;
    const anchor = minuteAt(e.currentTarget, e.clientX);
    g.current = { roomId: row.id, anchor, x: e.clientX, y: e.clientY, type: e.pointerType, moved: false };
    if (e.pointerType === "mouse") {
      const span = R.drag(row, anchor, anchor);
      if (!span) { g.current = null; return; }
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ roomId: row.id, span });
    }
  };
  const move = (row: TLRow, R: PickRules = rulesOf) => (e: React.PointerEvent<HTMLDivElement>) => {
    const s = g.current;
    if (!s || s.roomId !== row.id) return;
    if (Math.abs(e.clientX - s.x) > 6 || Math.abs(e.clientY - s.y) > 6) s.moved = true;
    if (s.type !== "mouse") return;
    const span = R.drag(row, s.anchor, minuteAt(e.currentTarget, e.clientX));
    if (span) setDrag({ roomId: row.id, span });
  };
  const up = (row: TLRow, R: PickRules = rulesOf, pick: (span: Span) => void = (sp) => onPick(row.id, sp)) => () => {
    const s = g.current;
    g.current = null;
    setDrag(null);
    if (!s || s.roomId !== row.id) return;
    // タッチ・ペンは click で開く（指を離した瞬間に開くと、続く click が開いたシートの背景に当たって閉じてしまう）
    if (s.type !== "mouse") { tapOk.current = !s.moved; return; }
    const span = s.moved && drag ? (R.settle ? R.settle(row, drag.span) : drag.span) : R.tap(row, s.anchor);
    if (span) pick(span);
  };
  const click = (row: TLRow, R: PickRules = rulesOf, pick: (span: Span) => void = (sp) => onPick(row.id, sp)) => (e: React.MouseEvent<HTMLDivElement>) => {
    if (!tapOk.current || e.target !== e.currentTarget) return;
    tapOk.current = false;
    const span = R.tap(row, minuteAt(e.currentTarget, e.clientX));
    if (span) pick(span);
  };
  const cancel = () => { g.current = null; tapOk.current = false; setDrag(null); };

  const shown = drag ?? (selection ? { roomId: selection.roomId, span: selection } : null);
  const off: Span[] = hours
    ? [{ start: open, end: Math.max(open, hours.open) }, { start: Math.min(close, hours.close), end: close }].filter((s) => s.end > s.start)
    : [{ start: open, end: close }];

  return (
    <div className="relative">
    <div ref={boxRef} className="overflow-x-auto overscroll-x-contain border-y border-neutral-200 md:border" data-timeline>
      <div style={{ width: `calc(var(--tl-label) + ${width}px)` }} className="[--tl-label:6.5rem] md:[--tl-label:9rem]">
        {/* 時刻の見出し */}
        <div className="flex h-7 border-b border-neutral-200 bg-white">
          <div className="sticky left-0 z-20 w-[var(--tl-label)] shrink-0 border-r border-neutral-200 bg-white" />
          <div className="relative" style={{ width }}>
            {hoursList.map((m) => (
              <span key={m} className="absolute top-1.5 pl-1 text-[11px] text-neutral-500 tabular-nums" style={{ left: (m - open) * PX }}>{fmtMin(m)}</span>
            ))}
          </div>
        </div>

        {topRow && (
          <div className="flex border-b-2 border-neutral-300 bg-neutral-50" style={{ height: topRow.height }} data-top-row>
            <div className="sticky left-0 z-20 flex w-[var(--tl-label)] shrink-0 flex-col justify-center border-r border-neutral-200 bg-neutral-50 px-2">
              <p className="truncate text-sm font-semibold">{topRow.label}</p>
              {topRow.note && <p className="text-[10px] leading-tight text-neutral-500">{topRow.note}</p>}
            </div>
            <div className={`relative select-none ${topRow.onPick ? "cursor-pointer" : ""}`} data-top-track
              {...(topRow.onPick ? {
                onPointerDown: down(topRowObj, TR), onPointerMove: move(topRowObj, TR), onPointerUp: up(topRowObj, TR, topRow.onPick),
                onPointerCancel: cancel, onClick: click(topRowObj, TR, topRow.onPick),
              } : {})}
              style={{ width, backgroundImage: "linear-gradient(to right, #d4d4d4 1px, transparent 1px), linear-gradient(to right, #f0f0f0 1px, transparent 1px)", backgroundSize: `${QW * 4}px 100%, ${QW}px 100%` }}>
              {topRow.render({ open, px: PX })}
              {shown?.roomId === TOP && (
                <div data-testid="tl-preview" className="pointer-events-none absolute inset-y-1 z-10 rounded-xs border-2 border-accent bg-accent-soft/70 px-1 text-[11px] font-semibold text-accent tabular-nums"
                  style={{ left: (shown.span.start - open) * PX, width: (shown.span.end - shown.span.start) * PX }}>
                  {fmtMin(shown.span.start)}-{fmtMin(shown.span.end)}
                </div>
              )}
            </div>
          </div>
        )}

        {rows.map((row) => (
          <div key={row.id} className="flex h-14 border-b border-neutral-200 last:border-b-0" data-room={row.id}>
            <div className="sticky left-0 z-20 flex w-[var(--tl-label)] shrink-0 flex-col justify-center border-r border-neutral-200 bg-white px-2">
              {(() => {
                const inner = (<>
                  <span className="truncate">{row.name}</span>
                  {row.badge && <span className="shrink-0 text-[10px] font-normal text-neutral-500">{row.badge}</span>}
                </>);
                return onRoomTap
                  ? <button type="button" data-room-name={row.id} onClick={() => onRoomTap(row.id)} aria-label={`${row.name}の写真・説明を見る`}
                      className="flex items-center gap-1 truncate text-left text-sm font-semibold underline decoration-neutral-300 decoration-dotted underline-offset-4">{inner}</button>
                  : <p className="flex items-center gap-1 truncate text-sm font-semibold">{inner}</p>;
              })()}
              {row.note && <p className="truncate text-[10px] leading-tight text-neutral-500">{row.note}</p>}
            </div>
            <div
              className="relative cursor-pointer select-none"
              data-track={row.id}
              style={{
                width,
                backgroundImage: "linear-gradient(to right, #d4d4d4 1px, transparent 1px), linear-gradient(to right, #f0f0f0 1px, transparent 1px)",
                backgroundSize: `${QW * 4}px 100%, ${QW}px 100%`,
              }}
              onPointerDown={down(row)} onPointerMove={move(row)} onPointerUp={up(row)} onPointerCancel={cancel} onClick={click(row)}
            >
              {off.map((s, i) => (
                <div key={i} className="pointer-events-none absolute inset-y-0 bg-neutral-100/80" style={{ left: (s.start - open) * PX, width: (s.end - s.start) * PX }} />
              ))}
              {(row.unavailable ?? []).map((s, i) => {
                const l = Math.max(s.start, open), r = Math.min(s.end, close);
                return r > l && <div key={`u${i}`} className="pointer-events-none absolute inset-y-0 bg-neutral-100/80" style={{ left: (l - open) * PX, width: (r - l) * PX }} />;
              })}
              {row.closed.map((c, i) => (
                <div key={`c${i}`} className="pointer-events-none absolute inset-y-0 overflow-hidden border-x border-neutral-300 px-1.5 pt-1 text-[11px] text-neutral-500"
                  style={{ left: (Math.max(c.start, open) - open) * PX, width: (Math.min(c.end, close) - Math.max(c.start, open)) * PX,
                    backgroundImage: "repeating-linear-gradient(135deg, #eee 0 6px, #fafafa 6px 12px)" }}>
                  {c.label ?? "予約不可"}
                </div>
              ))}
              {row.items.map((it) => {
                const l = Math.max(it.start, open), r = Math.min(it.end, close);
                if (r <= l) return null;
                const Tag = onItem ? "button" : "div";
                return (
                  <Tag key={it.id} type={onItem ? "button" : undefined} data-item={it.id} onClick={onItem ? () => onItem(it.id) : undefined}
                    title={`${fmtMin(it.start)}〜${fmtMin(it.end)} ${it.title}`}
                    className={`absolute inset-y-1 overflow-clip rounded-xs border-l-[3px] px-1.5 text-left text-[11px] leading-tight ${it.tentative ? "border-dashed" : ""}`}
                    style={{
                      left: (l - open) * PX + 1, width: (r - l) * PX - 2,
                      borderColor: it.color,
                      background: it.tentative ? "#fff" : tint(it.color, 0.2),
                      outline: it.tentative ? `1px dashed ${it.color}` : undefined, outlineOffset: -1,
                      color: it.tentative ? "#525252" : "#171717",
                    }}>
                    {/* 横スクロールでブロックの左端が部屋名の下に隠れても、文字は部屋名のすぐ右に残す */}
                    <span className="sticky inline-block max-w-full align-top" style={{ left: "calc(var(--tl-label) + 6px)" }}>
                      <span className="block truncate pt-1 tabular-nums text-neutral-600">{fmtMin(it.start)}-{fmtMin(it.end)}{it.tentative ? " 仮" : it.used ? " 済" : ""}</span>
                      <span className="block truncate font-semibold">{it.title}</span>
                      {it.sub && <span className="block truncate text-neutral-600">{it.sub}</span>}
                    </span>
                  </Tag>
                );
              })}
              {shown?.roomId === row.id && (
                <div data-testid="tl-preview" className="pointer-events-none absolute inset-y-1 z-10 rounded-xs border-2 border-accent bg-accent-soft/70 px-1 text-[11px] font-semibold text-accent tabular-nums"
                  style={{ left: (shown.span.start - open) * PX, width: (shown.span.end - shown.span.start) * PX }}>
                  {fmtMin(shown.span.start)}-{fmtMin(shown.span.end)}
                </div>
              )}
              {now != null && now >= open && now < close && (
                <div className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-red-600" style={{ left: (now - open) * PX }} />
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
    {pullNext && pull > 24 && (
      <div data-testid="pull-next" aria-hidden className={`pointer-events-none absolute inset-y-0 right-0 flex flex-col items-center justify-center overflow-hidden text-xs font-semibold ${pull >= 72 ? "bg-accent text-white" : "bg-accent-soft text-accent"}`}
        style={{ width: Math.min(pull - 24, 96) }}>
        <span className="whitespace-nowrap">→ 次の日</span>
        <span className="whitespace-nowrap tabular-nums">{pullNext.label}</span>
        {pull >= 72 && <span className="whitespace-nowrap text-[10px] font-normal">離すと切り替え</span>}
      </div>
    )}
    </div>
  );
}
