"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { fmtMin, tint } from "@/lib/types";
import { pickRange, snap, tapPick, type Span } from "@/lib/timeline";
import { stackClip, stackItems } from "@/lib/stack";
import type { Band } from "@/lib/bands";
import { zen } from "@/lib/zen";

/** 1本の予約ブロック */
export type TLItem = Span & { id: number; color: string; tentative: boolean; used: boolean; title: string; sub: string; /** マウスで動かすときの吸い付く単位（分）。既定は15。定期レッスンの回は5 */ step?: number };
export type TLRow = {
  id: number; name: string; note?: string; badge?: string;
  items: TLItem[];
  /** 予約不可枠・メンテナンス（斜線＋理由） */
  closed: (Span & { label?: string })[];
  /** そのほか選べない時間（過ぎた時間など。灰色） */
  unavailable?: Span[];
  /** 一般の画面：○△×の帯。指定すると、予約ブロック・斜線・灰色の代わりに、この帯だけを描く（選び方のルールは rules のまま） */
  bands?: Band[];
};

/** ○△×の帯の色と記号（色だけに頼らず、必ず記号を併記する） */
const BAND = {
  free: { bg: "#1fa35c", fg: "#ffffff", label: "空き" },                    // 濃い緑の帯に、白抜きの太い ○（空きが一番目立つ）
  warn: { bg: "#f6c445", fg: "#6b4300", label: "部屋は空き・駐車場なし" },   // 黄色の帯に、太めの △
  x: { bg: "#efefef", fg: "#bcbcbc", label: "予約不可" },                    // 薄いグレーの帯に、淡い ×
} as const;
const MARK_PX = 24;   // 記号の大きさ（px）
/** 15分ごと（薄い）・1時間ごと（少し濃い）の縦線。白と黒の半透明を並べて、帯の色に関係なく読めるようにする */
const QUARTER_LINES = "linear-gradient(to right, rgba(0,0,0,0.13) 1px, rgba(255,255,255,0.15) 1px, rgba(255,255,255,0.15) 2px, transparent 2px), linear-gradient(to right, rgba(0,0,0,0.20) 1px, rgba(255,255,255,0.20) 1px, rgba(255,255,255,0.20) 2px, transparent 2px)";

/** ○△×の記号（SVG。線の太さは、○△が 2.6、× が 2） */
function Mark({ kind }: { kind: "free" | "warn" | "x" }) {
  const common = { width: MARK_PX, height: MARK_PX, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
  if (kind === "free") return <svg {...common} strokeWidth={2.6}><circle cx="12" cy="12" r="7.5" /></svg>;
  if (kind === "warn") return <svg {...common} strokeWidth={2.6}><path d="M12 4.8 20.4 19H3.6Z" /></svg>;
  return <svg {...common} strokeWidth={2} width={18} height={18}><path d="M6 6l12 12M18 6 6 18" /></svg>;
}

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
export default function Timeline({ rows, range, hours, now, selection, onPick, onItem, onRoomTap, rules, scrollTo, topRow, pullNext, pullPrev, dragMove, stackOverlaps }: {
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
   * 指（タッチ）で、予約表を右端まで送ったあと、さらに左へ引っぱって（画面の幅の約3割）離すと次の日へ（pullPrev は逆：左端で右へ引っぱると前の日へ）。
   * label は端に出す「12/4」、toast は切り替えたあとに上に1秒出す「12月4日（金）」。切り替えるとき、予約表は横にスライドして入れ替わる
   */
  pullNext?: { label: string; toast: string; onGo: () => void };
  pullPrev?: { label: string; toast: string; onGo: () => void };
  /**
   * パソコンのマウスで予約ブロックをつかんで、別の部屋・時間（15分刻み）へ動かす（タッチでは動かない）。
   * 8px 以上動かすまでは、ふつうのクリック。置く前に invalid が true の場所は赤い影になる（最終の判定は呼び出し側＝サーバー）。Esc でキャンセル
   */
  /** 同じ部屋で重なっている予約（定期レッスンの2件重なり）を、その行の中で、上下2段に分けて見せる（管理画面）。重なっていない時間は、ふだんの高さ */
  stackOverlaps?: boolean;
  dragMove?: {
    canMove: (id: number) => boolean;
    invalid: (id: number, roomId: number, span: Span) => boolean;
    onDrop: (id: number, roomId: number, span: Span) => void;
  };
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
  for (let m = Math.ceil(open / 60) * 60; m < close; m += 60) hoursList.push(m);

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
  const stacks = useMemo(() => (stackOverlaps ? new Map(rows.map((r) => [r.id, stackItems(r.items)])) : null), [rows, stackOverlaps]);
  // PC（マウス）で乗せたときの、15分のマスの強調（一般の画面の帯の行だけ）
  const [hover, setHover] = useState<{ roomId: number; start: number } | null>(null);
  const [pull, setPull] = useState<{ dir: "next" | "prev"; shown: number; ready: boolean } | null>(null);   // 引っぱっている途中の表示
  const [slide, setSlide] = useState<"next" | "prev" | null>(null);   // 切り替えたときのスライド
  // 予約ブロックの移動（マウス）
  const [mv, setMv] = useState<{ id: number; roomId: number; span: Span; bad: boolean } | null>(null);
  const dmRef = useRef(dragMove);
  dmRef.current = dragMove;
  const suppressClick = useRef(false);
  const startMove = (row: TLRow, it: TLItem) => (e: React.PointerEvent) => {
    const dm = dmRef.current, box = boxRef.current;
    if (!dm || !box || e.pointerType !== "mouse" || e.button !== 0 || !dm.canMove(it.id)) return;   // マウスだけ。タッチでは何も変えない
    const sx = e.clientX, sy = e.clientY, sl = box.scrollLeft, dur = it.end - it.start;
    let dragging = false, dead = false;
    const prevSelect = document.body.style.userSelect;
    const target = (ev: PointerEvent) => {
      const tracks = [...box.querySelectorAll<HTMLElement>("[data-track]")].map((t) => ({ id: Number(t.dataset.track), b: t.getBoundingClientRect() }));
      let roomId = row.id;
      if (tracks.length) {
        const hit = tracks.find((t) => ev.clientY >= t.b.top && ev.clientY < t.b.bottom);
        roomId = hit ? hit.id : ev.clientY < tracks[0].b.top ? tracks[0].id : tracks[tracks.length - 1].id;
      }
      // 横：動かした分を15分単位に。日をまたがない（0:00〜24:00 の中、見えている範囲の中）
      const dmin = (ev.clientX - sx + (box.scrollLeft - sl)) / PX;
      const lo = Math.min(open, it.start), hi = Math.max(close - dur, it.start);
      const stp = it.step ?? 15;
      const start = Math.max(lo, Math.min(hi, it.start + Math.round(dmin / stp) * stp));
      return { roomId, span: { start, end: start + dur } };
    };
    const move = (ev: PointerEvent) => {
      if (dead) return;
      if (!dragging) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 8) return;   // 8px までは、ふつうのクリック
        dragging = true;
        document.body.style.userSelect = "none";
      }
      const t = target(ev);
      setMv({ id: it.id, ...t, bad: !!dmRef.current?.invalid(it.id, t.roomId, t.span) });
    };
    const key = (ev: KeyboardEvent) => { if (ev.key === "Escape") { dead = true; setMv(null); ev.preventDefault(); } };
    const finish = (ev: PointerEvent, cancel: boolean) => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancelEv); window.removeEventListener("keydown", key, true);
      document.body.style.userSelect = prevSelect;
      if (dragging || dead) { suppressClick.current = true; setTimeout(() => { suppressClick.current = false; }, 0); }   // 動かしたあとは、予約を開かない
      setMv(null);
      if (dragging && !dead && !cancel) {
        const t = target(ev);
        if (t.roomId !== row.id || t.span.start !== it.start) dmRef.current?.onDrop(it.id, t.roomId, t.span);
      }
    };
    const up = (ev: PointerEvent) => finish(ev, false);
    const cancelEv = (ev: PointerEvent) => finish(ev, true);
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancelEv); window.addEventListener("keydown", key, true);
  };
  const [toast, setToast] = useState<string | null>(null);            // 切り替えた直後に上に出す日付
  const pullRef = useRef({ next: pullNext, prev: pullPrev });
  pullRef.current = { next: pullNext, prev: pullPrev };
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const timers: number[] = [];
    const DEAD = 40, EDGE = 24;   // 40px までは何も出さない（誤作動を避ける）。画面の端から 24px 以内で始まった動きは、iPhone の戻るジェスチャーなので無視する
    type St = { x: number; y: number; state: "wait" | "pull" | "off"; nextOk: boolean; prevOk: boolean; go: number; dir?: "next" | "prev"; amount: number };
    let st: St | null = null;
    const atEnd = () => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
    const atStart = () => el.scrollLeft <= 0;
    const start = (e: TouchEvent) => {
      st = null;
      if (e.touches.length !== 1 || document.querySelector('[role="dialog"]')) return;
      const x = e.touches[0].clientX;
      if (x < EDGE || x > window.innerWidth - EDGE) return;
      // 指を置いた時点で、すでに端まで来ているときだけ数える（途中から勢いよく送って端に着いたときは、日を切り替えない）
      const nextOk = !!pullRef.current.next && atEnd(), prevOk = !!pullRef.current.prev && atStart();
      if (!nextOk && !prevOk) return;
      st = { x, y: e.touches[0].clientY, state: "wait", nextOk, prevOk, go: Math.min(160, Math.max(90, Math.round(el.clientWidth * 0.3))), amount: 0 };   // 切り替える量：画面の幅の約3割（スマホで 110〜120px）
    };
    const move = (e: TouchEvent) => {
      if (!st || st.state === "off") return;
      const raw = st.x - e.touches[0].clientX, dy = Math.abs(st.y - e.touches[0].clientY);
      if (st.state === "wait") {
        if (Math.abs(raw) + dy < 8) return;
        const dir = raw > 0 ? "next" : "prev";
        // 横向きがはっきりしている（縦の2倍以上）ときだけ。端と向きが合わない動き（右端で右へ戻す、など）は無視
        if (Math.abs(raw) >= dy * 2 && (dir === "next" ? st.nextOk : st.prevOk)) { st.state = "pull"; st.dir = dir; } else { st.state = "off"; return; }
      }
      const edgeOk = st.dir === "next" ? atEnd() : atStart();
      if (!edgeOk) { st.state = "off"; setPull(null); return; }
      st.amount = Math.max(0, st.dir === "next" ? raw : -raw);
      setPull({ dir: st.dir!, shown: Math.max(0, st.amount - DEAD), ready: st.amount >= st.go });
    };
    const end = (e: TouchEvent) => {
      const s = st; st = null;
      setPull(null);
      if (!s || s.state !== "pull" || !s.dir || e.type !== "touchend") return;
      const x = e.changedTouches[0]?.clientX ?? s.x;
      const amount = s.dir === "next" ? s.x - x : x - s.x;
      const p = pullRef.current[s.dir];
      if (amount < s.go || !p) return;
      p.onGo();
      setSlide(s.dir); setToast(p.toast);
      timers.push(window.setTimeout(() => setSlide(null), 400), window.setTimeout(() => setToast(null), 1100));
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", end, { passive: true });
    el.addEventListener("touchcancel", end, { passive: true });
    return () => { el.removeEventListener("touchstart", start); el.removeEventListener("touchmove", move); el.removeEventListener("touchend", end); el.removeEventListener("touchcancel", end); timers.forEach(clearTimeout); };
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
    <div ref={boxRef} className={`overflow-x-auto overscroll-x-contain border-y border-neutral-200 md:border ${slide === "next" ? "animate-slide-from-right" : slide === "prev" ? "animate-slide-from-left" : ""}`} data-timeline>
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
                  <span className="truncate">{zen(row.name)}</span>
                  {row.badge && <span className="shrink-0 text-[10px] font-normal text-neutral-500">{row.badge}</span>}
                </>);
                return onRoomTap
                  ? <button type="button" data-room-name={row.id} onClick={() => onRoomTap(row.id)} aria-label={`${row.name}の写真・説明を見る`}
                      className="flex items-center gap-1 truncate text-left text-sm font-semibold underline decoration-neutral-300 decoration-dotted underline-offset-4">{inner}</button>
                  : <p className="flex items-center gap-1 truncate text-sm font-semibold">{inner}</p>;
              })()}
              {row.note && <p className="truncate text-[10px] leading-tight text-neutral-500">{zen(row.note)}</p>}
            </div>
            <div
              className="relative cursor-pointer select-none"
              data-track={row.id}
              style={{
                width,
                // 一般の画面（帯）は、1時間ごとのごく薄い線だけ（15分の線はなし。15分のマスは、押したときの強調で見せる）
                ...(row.bands
                  ? { backgroundImage: "linear-gradient(to right, #f1f1f1 1px, transparent 1px)", backgroundSize: `${QW * 4}px 100%`, backgroundPosition: `${((60 - (open % 60)) % 60) * PX}px 0` }
                  : { backgroundImage: "linear-gradient(to right, #d4d4d4 1px, transparent 1px), linear-gradient(to right, #f0f0f0 1px, transparent 1px)", backgroundSize: `${QW * 4}px 100%, ${QW}px 100%` }),
              }}
              onPointerDown={down(row)} onPointerUp={up(row)} onPointerCancel={cancel} onClick={click(row)}
              onPointerMove={(e) => {
                move(row)(e);
                // 一般の画面（帯）：マウスを乗せたとき、15分のマスを強調する（なぞっている間・×の帯の上・指では出さない）
                if (!row.bands) return;
                if (e.pointerType !== "mouse" || g.current) return setHover(null);
                const m = minuteAt(e.currentTarget, e.clientX);
                const band = row.bands.find((b) => b.start <= m && m < b.end);
                setHover((h) => !band || band.kind === "x" ? null : h && h.roomId === row.id && h.start === m ? h : { roomId: row.id, start: m });
              }}
              onPointerLeave={() => setHover(null)}
            >
              {row.bands && row.bands.map((b, i) => {
                const w = (b.end - b.start) * PX - 2, c = BAND[b.kind];
                const bl = (b.start - open) * PX + 1;
                return (
                  <div key={`b${i}`} role="img" aria-label={c.label} data-band={b.kind} data-band-start={b.start} data-band-end={b.end}
                    className="pointer-events-none absolute inset-y-[7px] flex items-center overflow-hidden rounded-[10px]" style={{ left: bl, width: w, background: c.bg, color: c.fg, justifyContent: "center" }}>
                    {/* 記号は、連続した帯ごとに1つだけ、帯の中央（長い帯も中央に固定）。30分未満の帯は省く */}
                    {w + 2 >= 30 * PX && (
                      <span aria-hidden data-mark={b.kind} data-mark-pos="center" className="flex items-center justify-center" style={{ width: MARK_PX, height: MARK_PX }}><Mark kind={b.kind} /></span>
                    )}
                  </div>
                );
              })}
              {/* PC（幅768px以上、またはマウス操作）だけ：15分ごとの縦線を、帯の上に薄く重ねる（白と黒の半透明。1時間ごとの線は少し濃い）。クリック・なぞりの邪魔をしない */}
              {row.bands && (
                <div aria-hidden data-testid="tl-quarter" className="tl-quarter pointer-events-none absolute inset-y-[7px] left-0"
                  style={{ width, backgroundImage: QUARTER_LINES, backgroundSize: `${QW}px 100%, ${QW * 4}px 100%`, backgroundPosition: `0 0, ${((60 - (open % 60)) % 60) * PX}px 0` }} />
              )}
              {row.bands && hover?.roomId === row.id && !drag && (
                <div aria-hidden data-testid="tl-hover" className="tl-quarter pointer-events-none absolute inset-y-[3px] z-10 rounded-xs border-2 border-accent bg-accent-soft/70"
                  style={{ left: (hover.start - open) * PX, width: QW }} />
              )}
              {!row.bands && off.map((s, i) => (
                <div key={i} className="pointer-events-none absolute inset-y-0 bg-neutral-100/80" style={{ left: (s.start - open) * PX, width: (s.end - s.start) * PX }} />
              ))}
              {!row.bands && (row.unavailable ?? []).map((s, i) => {
                const l = Math.max(s.start, open), r = Math.min(s.end, close);
                return r > l && <div key={`u${i}`} className="pointer-events-none absolute inset-y-0 bg-neutral-100/80" style={{ left: (l - open) * PX, width: (r - l) * PX }} />;
              })}
              {!row.bands && row.closed.map((c, i) => (
                <div key={`c${i}`} className="pointer-events-none absolute inset-y-0 overflow-hidden border-x border-neutral-300 px-1.5 pt-1 text-[11px] text-neutral-500"
                  style={{ left: (Math.max(c.start, open) - open) * PX, width: (Math.min(c.end, close) - Math.max(c.start, open)) * PX,
                    backgroundImage: "repeating-linear-gradient(135deg, #eee 0 6px, #fafafa 6px 12px)" }}>
                  {c.label ?? "予約不可"}
                </div>
              ))}
              {!row.bands && row.items.map((it) => {
                const l = Math.max(it.start, open), r = Math.min(it.end, close);
                if (r <= l) return null;
                const Tag = onItem ? "button" : "div";
                // 重なっている予約は、重なっている時間だけ、上下2段（半分の高さ）に分ける
                const st = stacks?.get(row.id)?.get(it.id);
                const W = (r - l) * PX - 2;
                const clip = st ? stackClip(st.lane, st.ranges.map(([a, b]): [number, number] => [(a - l) * PX, (b - l) * PX]), W, 48) : undefined;
                return (
                  <Tag key={it.id} type={onItem ? "button" : undefined} data-item={it.id} onClick={onItem ? () => { if (suppressClick.current) return; onItem(it.id); } : undefined}
                    onPointerDown={dragMove && dragMove.canMove(it.id) ? startMove(row, it) : undefined} data-movable={dragMove?.canMove(it.id) || undefined}
                    title={`${fmtMin(it.start)}〜${fmtMin(it.end)} ${it.title}`} data-lane={st ? st.lane : undefined}
                    className={`absolute inset-y-1 overflow-clip rounded-xs border-l-[3px] px-1.5 text-left text-[11px] leading-tight ${it.tentative ? "border-dashed" : ""} ${mv?.id === it.id ? "opacity-40" : dragMove?.canMove(it.id) ? "cursor-grab" : ""}`}
                    style={{
                      left: (l - open) * PX + 1, width: (r - l) * PX - 2,
                      borderColor: it.color,
                      background: st ? tint(it.color, it.tentative ? 0.12 : 0.22) : it.tentative ? "#fff" : tint(it.color, 0.2),
                      outline: it.tentative && !st ? `1px dashed ${it.color}` : undefined, outlineOffset: -1,
                      color: it.tentative ? "#525252" : "#171717",
                      clipPath: clip,
                      ...(st ? { display: "flex", flexDirection: "column", justifyContent: "flex-start", alignItems: "flex-start" } : {}),
                    }}>
                    {/* 横スクロールでブロックの左端が部屋名の下に隠れても、文字は部屋名のすぐ右に残す */}
                    {st ? (
                      <span className="sticky block w-fit max-w-full" style={{ left: "calc(var(--tl-label) + 6px)", marginTop: st.lane === 1 ? 28 : 3 }}>
                        <span className="block truncate font-semibold" style={{ lineHeight: "16px" }}>{it.tentative ? "仮 " : ""}{it.title} <span className="font-normal tabular-nums text-neutral-600">{fmtMin(it.start)}</span></span>
                      </span>
                    ) : (
                    <span className="sticky inline-block max-w-full align-top" style={{ left: "calc(var(--tl-label) + 6px)" }}>
                      <span className="block truncate pt-1 tabular-nums text-neutral-600">{fmtMin(it.start)}-{fmtMin(it.end)}{it.tentative ? " 仮" : it.used ? " 済" : ""}</span>
                      <span className="block truncate font-semibold">{it.title}</span>
                      {it.sub && <span className="block truncate text-neutral-600">{it.sub}</span>}
                    </span>
                    )}
                  </Tag>
                );
              })}
              {mv && mv.roomId === row.id && (
                <div data-testid="move-ghost" data-bad={mv.bad || undefined} aria-hidden
                  className={`pointer-events-none absolute inset-y-1 z-10 rounded-xs border-2 px-1 text-[11px] font-semibold tabular-nums ${mv.bad ? "border-red-600 bg-red-200/70 text-red-800" : "border-accent bg-accent-soft/80 text-accent"}`}
                  style={{ left: (mv.span.start - open) * PX, width: (mv.span.end - mv.span.start) * PX }}>
                  {fmtMin(mv.span.start)}-{fmtMin(mv.span.end)}{mv.bad ? " 置けない可能性" : ""}
                </div>
              )}
              {shown?.roomId === row.id && (
                <div data-testid="tl-preview" className="pointer-events-none absolute inset-y-1 z-10 rounded-xs border-2 border-accent bg-accent-soft/70 px-1 text-[11px] font-semibold text-accent tabular-nums"
                  style={{ left: (shown.span.start - open) * PX, width: (shown.span.end - shown.span.start) * PX, ...(row.bands ? { backgroundImage: "linear-gradient(to right, rgba(47,85,196,0.35) 1px, transparent 1px)", backgroundSize: `${QW}px 100%` } : {}) }}>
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
    {pull && pull.shown > 0 && (() => {
      const p = pull.dir === "next" ? pullNext : pullPrev;
      return p && (
        <div data-testid={`pull-${pull.dir}`} aria-hidden className={`pointer-events-none absolute inset-y-0 ${pull.dir === "next" ? "right-0" : "left-0"} z-30 flex flex-col items-center justify-center overflow-hidden text-xs font-semibold ${pull.ready ? "bg-accent text-white" : "bg-accent-soft text-accent"}`}
          style={{ width: Math.min(pull.shown + 16, 104) }}>
          <span className="whitespace-nowrap">{pull.dir === "next" ? "→ 次の日" : "← 前の日"}</span>
          <span className="whitespace-nowrap tabular-nums">{p.label}</span>
          {pull.ready && <span className="whitespace-nowrap text-[10px] font-normal">離すと切り替え</span>}
        </div>
      );
    })()}
    {toast && (
      <div role="status" data-testid="day-toast" className="pointer-events-none absolute top-2 left-1/2 z-30 -translate-x-1/2 rounded-sm bg-neutral-900 px-3 py-1.5 text-sm font-semibold whitespace-nowrap text-white tabular-nums">{toast}</div>
    )}
    </div>
  );
}
