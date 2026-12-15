"use client";
import { fail } from "@/components/FailDialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { addDays, fmtDate, fromISO, nowJST, toISO, weekday, WEEKDAYS } from "@/lib/date";
import { CATEGORIES, CATEGORY_KEYS, isActive } from "@/lib/booking";
import { useShopCalendar } from "@/lib/useShopCalendar";
import { DEFAULT_LESSON_SETTINGS, describe, explain, fetchLessonSettings, fetchReservations, fetchTeachers, fetchWindow, quotePrice, yen, type LessonSettings, type ReservationRow, type RoomRow } from "@/lib/admin";
import { RoomInfoSheet } from "@/components/PhotoViewer";
import DateBar, { stripOf } from "@/components/DateBar";
import { blockersOf, type Occ } from "@/lib/overlap";
import { countsParking, fetchShopDay, parkingPeak, parkingRuns, visitGroups, type AbsenceRow, type VisitRow } from "@/lib/shopRow";
import { AbsenceSheet, ROW_H, ShopRowContent, VisitSheet } from "@/components/admin/ShopRow";
import Timeline, { type TLRow } from "@/components/Timeline";
import BookingEditor, { draftOf, newDraft, type Draft } from "@/components/admin/BookingEditor";
import MoveSessionSheet, { type MoveTarget } from "@/components/admin/MoveSessionSheet";
import BottomSheet from "@/components/BottomSheet";
import { fmtMin } from "@/lib/types";
import { Button, Notice, inputCls } from "@/components/ui";
import type { SearchPick } from "@/components/admin/SearchTab";


export default function DayTab({ rooms, staff, pick, onPickUsed, onVenueFees }: {
  rooms: RoomRow[]; staff: string;
  /** 売上 → 会場費（定期レッスン）を、その月（YYYY-MM）で開く */
  onVenueFees?: (month: string) => void;
  /** 空き教室検索から「予約へ」で来たとき：その日を開いて一般貸出の新規予約フォームを出す */
  pick?: SearchPick | null; onPickUsed?: () => void;
}) {
  const [now, setNow] = useState(nowJST);
  // メールのリンク（?date=2026-12-05）から開いたときは、その日を出す
  const [date, setDate] = useState(() => {
    try { const q = new URLSearchParams(window.location.search).get("date"); if (q && /^\d{4}-\d{2}-\d{2}$/.test(q)) return q; } catch { /* 読めなければ今日 */ }
    return nowJST().date;
  });
  const [rows, setRows] = useState<ReservationRow[]>([]);
  const [error, setError] = useState("");
  const [failed, setFailed] = useState(false);
  const [infoRoom, setInfoRoom] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [moving, setMoving] = useState<MoveTarget | null>(null);
  // 一般来店の行（来店予定・不在）。読めなければ null（migration 017 の前など）＝行ごと出さない
  const [shop, setShop] = useState<{ visits: VisitRow[]; absences: AbsenceRow[] } | null>(null);
  const [cfg, setCfg] = useState<LessonSettings>(DEFAULT_LESSON_SETTINGS);
  const [teachers, setTeachers] = useState<string[]>([]);
  const [visitUi, setVisitUi] = useState<{ min: number; items: VisitRow[]; stay?: number | null } | null>(null);
  const [absenceUi, setAbsenceUi] = useState<AbsenceRow | { start: number; end: number } | null>(null);
  const { hoursOf, closedOf, range: shopRange } = useShopCalendar(date, date, reloadKey);
  // 予約表の時間帯：設定（既定 9:00〜21:00）を基本に、営業時間がそれより広ければ広げる
  const [base, setBase] = useState({ open: 9 * 60, close: 21 * 60 });
  useEffect(() => { fetchWindow().then(setBase); }, []);
  const range = { open: Math.min(base.open, shopRange.open), close: Math.max(base.close, shopRange.close) };

  useEffect(() => { const t = setInterval(() => setNow(nowJST()), 30_000); return () => clearInterval(t); }, []);
  useEffect(() => {
    if (!pick) return;
    setDate(pick.date);
    setEditing(newDraft({ ...pick, staff, category: "rental" }));
    onPickUsed?.();
  }, [pick, staff, onPickUsed]);

  const load = useCallback(async () => {
    const { data, error } = await fetchReservations(date, date);
    // 読み込みに失敗したときは、予約を空にしない（空きに見えて二重に入れてしまうのを防ぐ）。予約表を止めて、再読み込みを出す
    setError(error ? explain(error) : "");
    setFailed(!!error);
    if (error) return;
    setRows(data ?? []);
    setShop(await fetchShopDay(date));
  }, [date]);
  useEffect(() => { load(); }, [load, reloadKey]);
  useEffect(() => { fetchLessonSettings().then(setCfg); fetchTeachers().then(({ data }) => setTeachers((data ?? []).filter((t) => t.active).map((t) => t.name))); }, []);

  // 駐車場の状況：定期レッスン（前後の余白を含む）の台数と、来店予定の車（目安）
  const runs = useMemo(() => parkingRuns(
    rows.filter(countsParking).map((r) => {
      const d = describe(r);
      return { start: Math.max(0, d.start - cfg.lesson_buffer_min), end: Math.min(24 * 60, d.end + cfg.lesson_buffer_min), cars: r.parking };
    }),
    (shop?.visits ?? []).map((v) => ({ at: fromISO(v.visit_at).min, stay: v.stay_minutes, cars: v.cars })),
  ), [rows, shop, cfg.lesson_buffer_min]);

  const active = rows.filter(isActive);
  const cancelled = rows.filter((r) => r.status === "cancelled");

  const tlRows: TLRow[] = useMemo(() => rooms.map((room) => ({
    id: room.id, name: room.name, note: room.instruments ?? undefined, badge: room.is_public ? undefined : "非公開",
    closed: closedOf(room.id, date),
    items: active.filter((r) => r.room_id === room.id).map((r) => {
      const d = describe(r);
      return { id: r.id, start: d.start, end: d.end, step: r.lesson_id != null ? 5 : 15, color: CATEGORIES[r.category]?.color ?? "#6b6b6b",
        tentative: r.status === "tentative", used: r.status === "used",
        title: r.name, sub: [r.teacher && `${r.teacher}先生`, r.course, r.school].filter(Boolean).join("・") };
    }),
  })), [rooms, active, closedOf, date]);

  const undo = async (r: ReservationRow) => {
    const { error } = await supabase.from("reservations").update({ status: "confirmed" }).eq("id", r.id);
    if (error) return fail("取り消しの戻し", error);
    setReloadKey((k) => k + 1);
  };

  // 日付の帯に出す、7日分の予約の件数（キャンセルなどを除く）
  const stripDays = stripOf(date, now.date);
  const stripKey = `${stripDays[0]}~${stripDays[6]}`;
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    let live = true;
    fetchReservations(stripDays[0], stripDays[6]).then(({ data, error }) => {
      if (!live || error) return;
      const m: Record<string, number> = {};
      for (const r of (data ?? []).filter(isActive)) { const d = describe(r).date; m[d] = (m[d] ?? 0) + 1; }
      setCounts(m);
    }, () => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stripKey, reloadKey]);

  // ───────── 予約ブロックをマウスで動かして、別の部屋・時間へ変更する（パソコンのマウスだけ） ─────────
  // ・定期レッスンの回（lesson_id あり）：move_lesson_session（臨時変更。元の枠は一般貸出に開放）
  // ・それ以外：予約の部屋・開始・終了だけを書き換える（予約の編集の保存と同じ update。料金は DB が計算し直す）。重なり・駐車場の判定は、保存のときにサーバーが行う
  type Slot = { room: number; start: number; end: number };
  type Quote2 = { total: number } | null;
  type MoveReq = {
    id: number; name: string; kind: "lesson" | "booking"; from: Slot; to: Slot; bad: boolean;
    category: string; contact: string | null; paid: boolean; override: number | null; priceTotal: number; warnings: string[];
    /** 一般貸出の料金の前後（undefined＝計算中、null＝計算できなかった） */
    prices?: { before: Quote2; after: Quote2 } | null;
  };
  const [moveReq, setMoveReq] = useState<MoveReq | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  type Undo = { id: number; name: string; kind: "lesson" | "booking"; prev: Slot; extras: string[] };
  const [moveUndo, setMoveUndo] = useState<Undo | null>(null);
  const undoTimer = useRef<number | null>(null);
  const showUndo = (u: Undo) => {
    setMoveUndo(u);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => setMoveUndo(null), 8000);   // 数秒（8秒）だけ「元に戻す」を出す
  };
  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current); }, []);
  /** 動かせるのは、予定・確定の予約（定期レッスンの回・一般貸出・単発の通常レッスン・メンテナンスなど）。実施済み・キャンセル済み・削除済みは動かせない */
  const movable = (id: number) => { const r = rows.find((x) => x.id === id); return !!r && !r.deleted_at && (r.status === "tentative" || r.status === "confirmed"); };
  /** 置けない場所の目安（ほかの予約・予約不可・前後の余白・駐車場の上限）。最終の判定はサーバー */
  const moveInvalid = (id: number, roomId: number, span: { start: number; end: number }) => {
    const me = rows.find((x) => x.id === id);
    if (!me) return false;
    const buf = cfg.lesson_buffer_min;
    const others = rows.filter((o) => o.id !== id && isActive(o));
    const lap = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
    const isLesson = me.lesson_id != null;
    // 重なり：定期レッスンは、同時に2件まで（すでに2件ある時間に置くときだけ赤）。それ以外は、何とも重ならない
    if (blockersOf({ id, room_id: roomId, start: span.start, end: span.end, lesson: isLesson }, others.map(occOf)).length) return true;
    if (closedOf(roomId, date).some((c) => lap(c, span))) return true;
    // 定期レッスン以外を、定期レッスンの前後の余白に置くのは、目安として赤（定期レッスンどうしは、2件まで重ねられるので、余白は見ない）
    if (!isLesson && others.some((o) => o.room_id === roomId && o.lesson_id != null && lap({ start: describe(o).start - buf, end: describe(o).end + buf }, span))) return true;
    return false;   // 駐車場の上限は、赤にしない（確認の画面で警告を出す）
  };
  const occOf = (o: ReservationRow): Occ => { const x = describe(o); return { id: o.id, room_id: o.room_id, start: x.start, end: x.end, lesson: o.lesson_id != null }; };
  /** 駐車場の警告：前後の余白を含めた台数の合計（この予約を含む）が、上限（設定）を超えるとき。超えなければ null */
  const parkingWarn = (id: number, roomId: number, span: { start: number; end: number }) => {
    const me = rows.find((x) => x.id === id);
    if (!me || me.parking <= 0) return null;
    const buf = cfg.lesson_buffer_min;
    const runs = parkingRuns(rows.filter((o) => o.id !== id && isActive(o) && countsParking(o)).map((o) => { const x = describe(o); return { start: Math.max(0, x.start - buf), end: Math.min(24 * 60, x.end + buf), cars: o.parking }; }), []);
    const total = parkingPeak(runs, Math.max(0, span.start - buf), Math.min(24 * 60, span.end + buf)) + me.parking;
    return total > cfg.parking_limit ? `駐車場が${cfg.parking_limit}台を超えています（最大${total}台）` : null;
  };
  const slotLabel = (s: Slot) => `${fmtMin(s.start)}〜${fmtMin(s.end)} ${rooms.find((r) => r.id === s.room)?.name ?? s.room}`;
  const dateLabel = (d: string) => fmtDate(d).replace("(", "（").replace(")", "）");
  const shortDate = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}（${WEEKDAYS[weekday(d)]}）`;
  const customerCats = (c: string) => c !== "maint" && c !== "internal";   // お客さんがいる予約（連絡の案内を出す）
  async function dropMove(id: number, roomId: number, span: { start: number; end: number }) {
    const r = rows.find((x) => x.id === id);
    if (!r) return;
    const f = describe(r), newRoom = rooms.find((x) => x.id === roomId), oldRoom = rooms.find((x) => x.id === r.room_id);
    const warnings: string[] = [];
    const h = hoursOf(date);
    if (!h) warnings.push("この日は定休日です。");
    else if (span.start < h.open || span.end > h.close) warnings.push(`営業時間（${fmtMin(h.open)}〜${fmtMin(h.close)}）の外です。`);
    const cl = closedOf(roomId, date).filter((c) => c.start < span.end && span.start < c.end);
    if (cl.length) warnings.push(`予約不可枠（${cl.map((c) => c.label ?? "予約不可").join("・")}）にかかっています。`);
    if (newRoom && r.people > (newRoom.capacity ?? Infinity)) warnings.push(`定員（${newRoom.capacity}人）を超えています。`);
    if (oldRoom?.is_hall && !newRoom?.is_hall && (r.extras ?? []).length) warnings.push("ホールの追加楽器・設備は外れます。");
    const pw = parkingWarn(id, roomId, span);   // 駐車場が上限を超えても、止めない（警告だけ）
    if (pw) warnings.push(pw + "。");
    const req: MoveReq = {
      id, name: r.name, kind: r.lesson_id != null ? "lesson" : "booking", from: { room: r.room_id, start: f.start, end: f.end }, to: { room: roomId, start: span.start, end: span.end },
      bad: moveInvalid(id, roomId, span), category: r.category, contact: r.contact?.trim() || null, paid: r.payment === "paid", override: r.price_override, priceTotal: r.price_total, warnings,
    };
    setMoveReq(req);
    // 一般貸出：料金の前後（DB の quote_price）。手動修正が入っているときは、手動修正のまま
    if (req.kind === "booking" && r.category === "rental" && r.price_override == null) {
      const q = (room: number, s: number, e: number) => quotePrice({ category: r.category, room_id: room, start_at: toISO(date, s), end_at: toISO(date, e), people: r.people,
        extras: rooms.find((x) => x.id === room)?.is_hall ? (r.extras ?? []) : [], discount: r.discount, price_override: null });
      const [before, after] = await Promise.all([q(r.room_id, f.start, f.end), q(roomId, span.start, span.end)]);
      setMoveReq((cur) => (cur && cur.id === id ? { ...cur, prices: before && after ? { before, after } : null } : cur));
    }
  }
  async function commitMove() {
    if (!moveReq) return;
    const req = moveReq, r = rows.find((x) => x.id === req.id);
    setMoveBusy(true);
    const newRoom = rooms.find((x) => x.id === req.to.room);
    const { error } = req.kind === "lesson"
      ? await supabase.rpc("move_lesson_session", { p_reservation: req.id, p_start: toISO(date, req.to.start), p_end: toISO(date, req.to.end), p_room: req.to.room })
      : await supabase.from("reservations").update({ room_id: req.to.room, start_at: toISO(date, req.to.start), end_at: toISO(date, req.to.end), extras: newRoom?.is_hall ? (r?.extras ?? []) : [] }).eq("id", req.id);
    setMoveBusy(false);
    setMoveReq(null);
    if (error) return fail(req.kind === "lesson" ? "臨時変更" : "移動", error);   // 最終の判定はサーバー：置けなければ理由を出す
    setError("");
    setReloadKey((k) => k + 1);
    showUndo({ id: req.id, name: req.name, kind: req.kind, prev: req.from, extras: r?.extras ?? [] });
  }
  async function undoMove() {
    if (!moveUndo) return;
    const u = moveUndo;
    setMoveUndo(null);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    // 定期レッスンの回は元の枠へ（unmove）。それ以外は、書き換えた予約の元の部屋・時間へ
    const { error } = u.kind === "lesson"
      ? await supabase.rpc("unmove_lesson_session", { p_reservation: u.id })
      : await supabase.from("reservations").update({ room_id: u.prev.room, start_at: toISO(date, u.prev.start), end_at: toISO(date, u.prev.end), extras: rooms.find((x) => x.id === u.prev.room)?.is_hall ? u.extras : [] }).eq("id", u.id);
    if (error) return fail("元に戻す", error);
    setError("");
    setReloadKey((k) => k + 1);
  }

  const open = (p: { room_id: number; start: number; end: number }) => setEditing(newDraft({ date, staff, ...p }));
  const hours = hoursOf(date);

  return (
    <div>
      <DateBar date={date} today={now.date} onChange={setDate} closedOf={(d) => hoursOf(d) === null} counts={counts}>
        <Button variant="primary" className="h-11" onClick={() => open({ room_id: rooms[0]?.id ?? 0, start: hours?.open ?? 600, end: (hours?.open ?? 600) + 60 })} disabled={!rooms.length || failed}>
          新規予約
        </Button>
        {shop && (
          <>
            <Button className="h-11" disabled={failed} onClick={() => setVisitUi({ min: now.date === date ? Math.ceil(now.min / 15) * 15 : 15 * 60, items: [] })}>来店予定を追加</Button>
            <Button className="h-11" disabled={failed} onClick={() => setAbsenceUi({ start: 13 * 60, end: 15 * 60 })}>不在を追加</Button>
          </>
        )}
        <span className="ml-auto text-sm font-semibold tabular-nums">{active.length}件</span>
      </DateBar>

      <ul className="flex flex-wrap gap-x-4 gap-y-1 px-4 pb-3 text-xs text-neutral-600 md:px-0" aria-label="区分の色">
        {CATEGORY_KEYS.map((k) => (
          <li key={k} className="flex items-center gap-1.5"><i className="h-3 w-1 rounded-xs" style={{ background: CATEGORIES[k].color }} />{CATEGORIES[k].label}</li>
        ))}
        <li className="flex items-center gap-1.5"><i className="h-3 w-3 rounded-xs border border-dashed border-neutral-500" />仮予約</li>
        <li className="flex items-center gap-1.5"><i className="h-3 w-3 rounded-xs bg-neutral-100" />営業時間外</li>
      </ul>
      {error && <div className="mx-4 mb-3 md:mx-0"><Notice>{error}</Notice></div>}
      {failed && (
        <div className="mx-4 my-6 border border-neutral-200 p-6 text-center md:mx-0" data-testid="day-load-failed">
          <p className="text-sm font-semibold">この日の予約を読み込めませんでした</p>
          <p className="mt-1 text-xs text-neutral-500">読み込めるまで、予約の追加・変更はできません（空いているように見えても、予約が入っている場合があります）。</p>
          <Button variant="primary" className="mt-4" onClick={() => setReloadKey((k) => k + 1)}>再読み込み</Button>
        </div>
      )}

      {!failed && <>
      <Timeline rows={tlRows} stackOverlaps onRoomTap={(id) => setInfoRoom(id)}
        dragMove={{
          canMove: movable, invalid: moveInvalid,
          onDrop: (id, roomId, span) => { void dropMove(id, roomId, span); },
        }}
        pullNext={{ label: `${Number(addDays(date, 1).slice(5, 7))}/${Number(addDays(date, 1).slice(8, 10))}`, toast: fmtDate(addDays(date, 1)).replace("(", "（").replace(")", "）"), onGo: () => setDate((d) => addDays(d, 1)) }}
        pullPrev={{ label: `${Number(addDays(date, -1).slice(5, 7))}/${Number(addDays(date, -1).slice(8, 10))}`, toast: fmtDate(addDays(date, -1)).replace("(", "（").replace(")", "）"), onGo: () => setDate((d) => addDays(d, -1)) }} range={range} hours={hours} now={date === now.date ? now.min : null}
        scrollTo={{ key: date, minute: date === now.date ? now.min - 60 : (hours?.open ?? range.open) }}
        selection={editing && !editing.id && editing.date === date ? { roomId: editing.room_id, start: editing.start, end: editing.end } : null}
        onPick={(roomId, s) => open({ room_id: roomId, ...s })}
        onItem={(id) => { const r = rows.find((x) => x.id === id); if (r) setEditing(draftOf(r)); }}
        topRow={shop ? {
          label: "一般来店", note: "管理者だけに表示", height: ROW_H,
          // 空いているところ：タップ＝その時刻（15分単位）の来店予定。ドラッグした範囲は「おおよその在店時間」に入る
          onPick: (sp) => setVisitUi({ min: sp.start, items: [], stay: sp.end - sp.start > 15 ? sp.end - sp.start : null }),
          render: ({ open: o, px }) => (
            <ShopRowContent date={date} open={o} px={px} runs={runs} limit={cfg.parking_limit} absences={shop.absences}
              groups={visitGroups(shop.visits)} onAbsence={(a) => setAbsenceUi(a)} onGroup={(g) => setVisitUi(g)} />
          ),
        } : undefined} />
      {shop && (
        <p className="px-4 pt-2 text-xs text-neutral-500 md:px-0" data-testid="shop-help">
          「一般来店」の行：上の帯＝駐車場の台数（定期レッスン＋来店予定の車は目安。上限 {cfg.parking_limit}台、近いと赤）、黄色＝担当者の不在、印＝来店予定（「15:00頃 2件」。押すと詳細）。お客さんの画面には出ません。
        </p>
      )}
      <p className="px-4 pt-2 text-xs text-neutral-500 md:px-0">空いている時間を押すと1時間で新規予約（PC はドラッグで範囲指定）。予約を押すと編集。</p>

      {cancelled.length > 0 && (
        <div className="mt-6 px-4 md:px-0">
          <h3 className="border-b border-neutral-200 pb-2 text-sm font-bold">この日のキャンセル済み（{cancelled.length}件）</h3>
          <ul className="divide-y divide-neutral-200">
            {cancelled.map((r) => (
              <li key={r.id} className="flex items-center gap-3 py-2.5 text-sm">
                <span className="tabular-nums text-neutral-500 line-through">{describe(r).time}</span>
                <span className="min-w-0 flex-1 truncate">{r.name}<span className="text-neutral-500">　{rooms.find((x) => x.id === r.room_id)?.name}　{CATEGORIES[r.category]?.label}</span></span>
                <Button className="h-9" onClick={() => setEditing(draftOf(r))}>開く</Button>
                <Button className="h-9" onClick={() => undo(r)}>取り消す</Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      </>}

      {infoRoom != null && rooms.find((r) => r.id === infoRoom) && <RoomInfoSheet room={rooms.find((r) => r.id === infoRoom)!} onClose={() => setInfoRoom(null)} />}
      {moveReq && (
        <BottomSheet onClose={() => setMoveReq(null)} label="変更の確認">
          <div className="space-y-4 pt-1" data-testid="move-confirm">
            <p className="text-sm font-semibold text-accent">{moveReq.kind === "lesson" ? "臨時変更（この1回だけ）" : "予約の部屋・時間の変更"}</p>
            {moveReq.kind === "lesson" ? (
              <p className="text-base leading-relaxed">
                {moveReq.name}のレッスンを、{dateLabel(date)} {slotLabel(moveReq.from)} から、{slotLabel(moveReq.to)} に変更しますか？元の枠は一般貸出に開放されます。
              </p>
            ) : (
              <p className="text-base leading-relaxed">
                {moveReq.name}様の予約を、{shortDate(date)}{slotLabel(moveReq.from)} から、{slotLabel(moveReq.to)} に変更しますか？
              </p>
            )}
            {moveReq.kind === "booking" && moveReq.category === "rental" && (
              <p className="text-sm tabular-nums" data-testid="move-price">
                {moveReq.override != null ? <>料金は手動修正のままです（税込 {yen(moveReq.priceTotal)}）。</>
                  : moveReq.prices === undefined ? <span className="text-neutral-500">料金を計算中…</span>
                  : moveReq.prices === null ? <span className="text-neutral-500">料金を計算できませんでした（保存のときにサーバーが計算します）。</span>
                  : <>料金（税込） {yen(moveReq.prices.before!.total)} → <b>{yen(moveReq.prices.after!.total)}</b>{moveReq.prices.before!.total === moveReq.prices.after!.total ? "（変わりません）" : ""}</>}
              </p>
            )}
            {moveReq.kind === "booking" && customerCats(moveReq.category) && (
              <p className="text-sm" data-testid="move-contact">
                {moveReq.contact ? <>お客さんには連絡が行きません。連絡先：{moveReq.contact}</> : <>連絡先がないため、お客さんに連絡できません。</>}
              </p>
            )}
            {moveReq.paid && <p className="text-sm font-semibold" data-testid="move-paid">入金済みです。</p>}
            {moveReq.warnings.length > 0 && <Notice tone="warn">{moveReq.warnings.join(" ")}</Notice>}
            {moveReq.bad && <Notice>この場所は、ほかの予約・予約不可・前後の余白・駐車場の上限にかかっている可能性があります。変更を押すと、サーバーが最終の判定をします。</Notice>}
            <div className="flex gap-2">
              <Button variant="primary" className="min-w-28" disabled={moveBusy} onClick={commitMove}>{moveBusy ? "変更中…" : "変更する"}</Button>
              <Button disabled={moveBusy} onClick={() => setMoveReq(null)}>やめる</Button>
            </div>
          </div>
        </BottomSheet>
      )}
      {moveUndo && (
        <div role="status" data-testid="move-undo" className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-md items-center gap-3 rounded-sm bg-neutral-900 px-4 py-3 text-sm text-white">
          <span className="min-w-0 flex-1">{moveUndo.kind === "lesson" ? `${moveUndo.name}のレッスンを、この1回だけ変更しました。` : `${moveUndo.name}様の予約を変更しました。`}</span>
          <button type="button" onClick={undoMove} className="h-9 shrink-0 rounded-sm border border-white/60 px-3 font-semibold">元に戻す</button>
        </div>
      )}
      {editing && (
        <BookingEditor initial={editing} rooms={rooms} others={rows} hoursOf={hoursOf} closedOf={closedOf} range={range}
          onClose={() => setEditing(null)} onMove={(t) => { setEditing(null); setMoving(t); }} onVenueFees={onVenueFees}
          onSaved={(d) => { setEditing(null); setDate(d); setReloadKey((k) => k + 1); }} />
      )}
      {visitUi && (
        <VisitSheet date={date} minute={visitUi.min} items={visitUi.items} staff={staff} stay={visitUi.stay}
          onSwitch={() => { const u = visitUi; setVisitUi(null); setAbsenceUi({ start: u.min, end: Math.min(24 * 60, u.min + Math.max(60, u.stay ?? 0)) }); }} onClose={() => setVisitUi(null)}
          onSaved={() => { setVisitUi(null); setReloadKey((k) => k + 1); }} />
      )}
      {absenceUi && (
        <AbsenceSheet date={date} absence={"id" in absenceUi ? absenceUi : null} from={"id" in absenceUi ? undefined : absenceUi} teachers={teachers}
          onSwitch={() => { const u = absenceUi; setAbsenceUi(null); if (!("id" in u)) setVisitUi({ min: u.start, items: [], stay: null }); }} onClose={() => setAbsenceUi(null)}
          onSaved={() => { setAbsenceUi(null); setReloadKey((k) => k + 1); }} />
      )}
      {moving && <MoveSessionSheet target={moving} rooms={rooms} onClose={() => setMoving(null)} onDone={() => { setMoving(null); setReloadKey((k) => k + 1); }} />}
    </div>
  );
}
