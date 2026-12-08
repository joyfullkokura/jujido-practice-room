"use client";
import { fail } from "@/components/FailDialog";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { WEEKDAYS, dayNum, fromISO, monthNum, nowJST, weekday } from "@/lib/date";
import { fmtMin } from "@/lib/types";
import { editable, monthLabel, sessionsOf, shift, type Session } from "@/lib/lessonMonth";
import { explain, fetchLessonSessions, type LessonRow, type ReservationRow, type RoomRow } from "@/lib/admin";
import { monthDays } from "@/lib/stats";
import MoveSessionSheet, { type MoveTarget } from "@/components/admin/MoveSessionSheet";
import { Badge, Button, Notice } from "@/components/ui";

type Result = { lesson: number; confirmed: number; released: number; failures: { day: string; reason: string }[] };
const short = (d: string) => `${monthNum(d)}/${dayNum(d)}(${WEEKDAYS[weekday(d)]})`;
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * 月末の確定：その月の実施日に✓を付け外しして確定する。
 * ✓の日は「確定」、外した日は「開放」（一般貸出に開放される）。スマホで素早く付け外しできるよう、日付を大きなボタンにしている。
 */
export default function LessonMonthView({ lessons, rooms, initialMonth, onChanged }: {
  lessons: LessonRow[]; rooms: RoomRow[]; initialMonth: string; onChanged: () => void;
}) {
  const today = nowJST().date;
  const [month, setMonth] = useState(initialMonth);
  const [rows, setRows] = useState<ReservationRow[]>([]);
  const [checks, setChecks] = useState<Record<number, string[]>>({});
  const [moving, setMoving] = useState<MoveTarget | null>(null);
  const [error, setError] = useState("");
  const [results, setResults] = useState<Result[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const d = monthDays(month);
    const { data, error } = await fetchLessonSessions(d[0], d[d.length - 1]);
    setError(error ? explain(error) : "");
    setRows(data ?? []);
    setChecks({});
  }, [month]);
  useEffect(() => { setResults(null); load(); }, [load]);

  const roomName = (id: number) => rooms.find((r) => r.id === id)?.name ?? String(id);
  /** この月に回がある定期レッスン */
  const cards = useMemo(() => lessons
    .map((l) => ({ l, ss: sessionsOf(rows, l.id, month) }))
    .filter((x) => x.ss.length > 0), [lessons, rows, month]);

  const base = (ss: Session[]) => ss.filter((s) => editable(s, today) && s.status !== "released").map((s) => s.date);
  const checkedOf = (l: LessonRow, ss: Session[]) => checks[l.id] ?? base(ss);
  const fixedCount = (ss: Session[]) => ss.filter((s) => !editable(s, today) && s.status !== "released").length;
  const countNow = (l: LessonRow, ss: Session[]) => fixedCount(ss) + checkedOf(l, ss).length;
  const pending = (l: LessonRow, ss: Session[]) => {
    const ed = ss.filter((s) => editable(s, today));
    return ed.length > 0 && (ed.some((s) => s.status === "tentative") || !same(checkedOf(l, ss), base(ss)));
  };
  const mismatch = (l: LessonRow, ss: Session[]) => l.plan_count != null && countNow(l, ss) !== l.plan_count;

  const toggle = (l: LessonRow, ss: Session[], date: string) => {
    const cur = checkedOf(l, ss);
    setChecks({ ...checks, [l.id]: cur.includes(date) ? cur.filter((d) => d !== date) : [...cur, date] });
    setResults(null);
  };

  async function save(targets: typeof cards) {
    const bad = targets.filter(({ l, ss }) => mismatch(l, ss));
    if (bad.length && !confirm(`✓の数がプランの回数と違う定期レッスンがあります。\n${bad.map(({ l, ss }) => `・${l.student_name}：✓ ${countNow(l, ss)}回（プラン 月${l.plan_count}回）`).join("\n")}\n\nこのまま確定しますか？`)) return;
    setBusy(true); setError(""); setResults(null);
    const { data, error } = await supabase.rpc("confirm_lesson_months", {
      p_month: `${month}-01`, p_items: targets.map(({ l, ss }) => ({ lesson: l.id, days: checkedOf(l, ss) })) });
    setBusy(false);
    if (error) return fail("確定", error);
    setResults(data as Result[]);
    await load();
    onChanged();
  }

  const pendingCards = cards.filter(({ l, ss }) => pending(l, ss));
  const mismatchCount = cards.filter(({ l, ss }) => mismatch(l, ss)).length;
  const nameOf = (id: number) => lessons.find((l) => l.id === id)?.student_name ?? `#${id}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex">
          <Button className="rounded-r-none px-3" aria-label="前の月" onClick={() => setMonth(shift(month, -1))}>‹</Button>
          <span className="-ml-px flex h-11 min-w-28 items-center justify-center border border-neutral-300 px-3 text-base font-bold tabular-nums">{month.slice(0, 4)}年{monthLabel(month)}</span>
          <Button className="-ml-px rounded-l-none px-3" aria-label="次の月" onClick={() => setMonth(shift(month, 1))}>›</Button>
        </div>
        <p className="text-sm tabular-nums" data-testid="month-summary">
          {cards.length}件中　未確定 <b>{pendingCards.length}</b>件
          {mismatchCount > 0 && <span className="ml-2 text-red-700">プランと合わない {mismatchCount}件</span>}
        </p>
      </div>
      <p className="text-xs text-neutral-500">実際にレッスンを行う日に✓を付けたままにし、行わない日は外します。✓を外した日は「開放」になり、一般の予約画面で貸出に使えるようになります（外した日は、あとから✓に戻せます）。</p>
      {error && <Notice>{error}</Notice>}
      {results && (
        <div className="space-y-2" data-testid="confirm-result">
          <Notice tone="info">確定しました：確定 {results.reduce((a, r) => a + r.confirmed, 0)}件・開放 {results.reduce((a, r) => a + r.released, 0)}件</Notice>
          {results.flatMap((r) => r.failures.map((f) => ({ ...f, lesson: r.lesson }))).map((f) => (
            <Notice key={`${f.lesson}${f.day}`}>{nameOf(f.lesson)} {short(f.day)}：{f.reason}（この日は✓に戻せませんでした）</Notice>
          ))}
        </div>
      )}

      <ul className="space-y-4" aria-label="月末の確定">
        {cards.map(({ l, ss }) => {
          const on = checkedOf(l, ss);
          const bad = mismatch(l, ss);
          const done = !pending(l, ss);
          return (
            <li key={l.id} data-lesson={l.id} className="border border-neutral-200 p-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-base font-bold">{l.student_name}</span>
                <Badge tone={done ? "accent" : "neutral"}>{done ? "確定済み" : "未確定"}</Badge>
                <span className="text-xs text-neutral-600">{l.teacher ? `${l.teacher}先生　` : ""}毎週{WEEKDAYS[l.weekday]}曜 {fmtMin(Number(l.start_time.slice(0, 2)) * 60 + Number(l.start_time.slice(3, 5)))}〜　{roomName(l.room_id)}</span>
                <span className={`ml-auto text-sm font-semibold tabular-nums ${bad ? "text-red-700" : ""}`} data-testid="count">
                  ✓ {countNow(l, ss)}／{l.plan_count ? `月${l.plan_count}回` : "プラン未設定"}
                </span>
              </div>
              {bad && <p className="mt-1 text-xs text-red-700" role="alert">✓の数がプラン（月{l.plan_count}回）と合っていません。行わない日の✓を外してください。</p>}
              <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5">
                {ss.map((s) => {
                  const ed = editable(s, today);
                  const checked = ed ? on.includes(s.date) : s.status !== "released";
                  return (
                    <li key={s.id} data-date={s.date}>
                      {ed ? (
                        <button type="button" aria-pressed={checked} onClick={() => toggle(l, ss, s.date)}
                          className={`flex h-14 w-full items-center gap-2 rounded-sm border px-3 text-left ${checked ? "border-accent bg-accent-soft" : "border-neutral-300 bg-white text-neutral-500"}`}>
                          <span className={`flex size-6 shrink-0 items-center justify-center rounded-xs border text-sm ${checked ? "border-accent bg-accent text-white" : "border-neutral-400"}`}>{checked ? "✓" : ""}</span>
                          <span className="text-base font-semibold tabular-nums">{short(s.date)}</span>
                          <span className="ml-auto text-xs">{checked ? "実施" : "開放"}</span>
                        </button>
                      ) : (
                        <div className="flex h-14 w-full flex-col justify-center rounded-sm border border-dashed border-neutral-300 px-3 text-xs text-neutral-600">
                          <span className="font-semibold tabular-nums text-neutral-800">{short(s.date)}</span>
                          <span>{s.moved ? `臨時 ${fmtMin(s.start)}〜 ${roomName(s.roomId)}` : s.status === "used" ? "実施済み" : s.status === "released" ? "開放（過ぎた日）" : "過ぎた回"}</span>
                        </div>
                      )}
                      {(ed || s.moved) && (
                        <button type="button" className="mt-1 h-9 text-xs text-accent" onClick={() => setMoving({
                          id: s.id, student: l.student_name, date: s.date, start: s.start, end: s.end, room_id: s.roomId,
                          moved_from: s.row.moved_from ? (() => { const m = fromISO(s.row.moved_from!); return { date: m.date, start: m.min, room_id: s.row.moved_from_room ?? s.roomId }; })() : null })}>
                          {s.moved ? "臨時変更を見る" : "臨時変更"}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              <div className="mt-3">
                <Button variant={done ? "secondary" : "primary"} className="w-full md:w-auto" disabled={busy || ss.every((s) => !editable(s, today))} onClick={() => save([{ l, ss }])}>
                  {done ? "もう一度確定する" : `${l.student_name} を確定する`}
                </Button>
              </div>
            </li>
          );
        })}
        {!cards.length && !error && <li className="py-8 text-center text-sm text-neutral-500">この月の定期レッスンの回はありません</li>}
      </ul>

      {pendingCards.length > 1 && (
        <div className="sticky bottom-0 -mx-4 border-t border-neutral-200 bg-white px-4 py-3 md:mx-0">
          <Button variant="primary" className="w-full" disabled={busy} onClick={() => save(pendingCards)}>
            {busy ? "確定中…" : `この月をまとめて確定（${pendingCards.length}件）`}
          </Button>
        </div>
      )}

      {moving && <MoveSessionSheet target={moving} rooms={rooms} onClose={() => setMoving(null)} onDone={() => { setMoving(null); load(); onChanged(); }} />}
    </div>
  );
}

