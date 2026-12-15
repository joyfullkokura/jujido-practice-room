"use client";
import { fail } from "@/components/FailDialog";
import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { fmtDate, toISO } from "@/lib/date";
import { fmtMin } from "@/lib/types";
import { explain, type RoomRow } from "@/lib/admin";
import BottomSheet from "@/components/BottomSheet";
import { Button, Field, Notice, TimeSelect, inputCls } from "@/components/ui";

/** 臨時変更の対象（定期レッスンの1回） */
export type MoveTarget = {
  id: number; student: string; date: string; start: number; end: number; room_id: number;
  /** すでに臨時変更している回の、元の日時・部屋 */
  moved_from?: { date: string; start: number; room_id: number } | null;
};

/** 特定の1回だけ、日時や部屋を臨時で変える。元の枠は空いて一般貸出に開放される */
export default function MoveSessionSheet({ target: t, rooms, onClose, onDone }: { target: MoveTarget; rooms: RoomRow[]; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState(t.date);
  const [start, setStart] = useState(t.start);
  const [end, setEnd] = useState(t.end);
  const [room, setRoom] = useState(t.room_id);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const roomName = (id: number) => rooms.find((r) => r.id === id)?.name ?? String(id);
  const original = t.moved_from ?? { date: t.date, start: t.start, room_id: t.room_id };

  async function move(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (end <= start) return setError("終了は開始より後にしてください。");
    if (date === t.date && start === t.start && end === t.end && room === t.room_id) return setError("変更がありません。");
    setBusy(true);
    const { error } = await supabase.rpc("move_lesson_session", { p_reservation: t.id, p_start: toISO(date, start), p_end: toISO(date, end), p_room: room });
    setBusy(false);
    if (error) return fail("臨時変更", error);
    onDone();
  }
  async function back() {
    if (!confirm("元の曜日・時間・部屋に戻しますか？\n臨時の枠は一般貸出に開放されます。")) return;
    setBusy(true);
    const { error } = await supabase.rpc("unmove_lesson_session", { p_reservation: t.id });
    setBusy(false);
    if (error) return fail("元に戻す", error);
    onDone();
  }

  return (
    <BottomSheet onClose={onClose} label="臨時変更">
      <form onSubmit={move} className="space-y-4 pt-1">
        <div>
          <p className="text-sm font-semibold text-accent">臨時変更（この1回だけ）</p>
          <h2 className="text-xl font-bold">{t.student}</h2>
          <p className="mt-1 text-sm tabular-nums text-neutral-600">
            元の枠：{fmtDate(original.date)} {fmtMin(original.start)}〜 {roomName(original.room_id)}
          </p>
        </div>
        <Field label="日付"><input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className={`${inputCls} tabular-nums`} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="開始"><TimeSelect label="臨時の開始時刻" value={start} onChange={(m) => { setStart(m); setEnd(Math.max(m + 5, m + (end - start))); }} from={6 * 60} to={23 * 60 + 55} step={5} /></Field>
          <Field label="終了"><TimeSelect label="臨時の終了時刻" value={end} onChange={setEnd} from={6 * 60 + 5} to={24 * 60} step={5} /></Field>
        </div>
        <Field label="部屋">
          <select aria-label="臨時の部屋" value={room} onChange={(e) => setRoom(Number(e.target.value))} className={inputCls}>
            {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}{r.is_public ? "" : "（非公開）"}</option>)}
          </select>
        </Field>
        <p className="text-xs text-neutral-500">変更すると、元の枠（{fmtDate(original.date)} {fmtMin(original.start)}〜 {roomName(original.room_id)}）は一般貸出に開放されます。変更先がほかの予約と重なる場合や、駐車場が上限を超える場合は変更できません。</p>
        {error && <Notice>{error}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={busy}>{busy ? "変更中…" : "この1回だけ変更する"}</Button>
          <Button onClick={onClose}>閉じる</Button>
          {t.moved_from && <Button variant="danger" className="sm:ml-auto" onClick={back} disabled={busy}>元の曜日・時間に戻す</Button>}
        </div>
      </form>
    </BottomSheet>
  );
}
