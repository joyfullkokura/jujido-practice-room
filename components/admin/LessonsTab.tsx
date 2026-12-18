"use client";
import { fail } from "@/components/FailDialog";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { WEEKDAYS, fmtDate, nowJST } from "@/lib/date";
import { fmtMin } from "@/lib/types";
import { emptyFee, setMonthly, setRate, setVenue, teacherShare, type Fee } from "@/lib/lessonFee";
import { explain, fetchLessons, yen, type LessonRow, type RoomRow } from "@/lib/admin";
import BottomSheet from "@/components/BottomSheet";
import TeacherSelect from "@/components/admin/TeacherSelect";
import LessonMonthView from "@/components/admin/LessonMonthView";
import { monthLabel, shift, type Attention } from "@/lib/lessonMonth";
import { matchesAll } from "@/lib/fold";
import { zen } from "@/lib/zen";
import { Badge, Button, Field, Notice, SectionTitle, TimeSelect, inputCls } from "@/components/ui";

export type SkippedHold = { lesson: number; day: string; reason: string | null };
type PlanRow = { day: string; ok: boolean; reason: string | null; id: number | null };
const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const ORDER = [1, 2, 3, 4, 5, 6, 0];   // 月曜はじまり
const num = (v: string) => (v === "" ? null : Number(v));

type Form = {
  id?: number; student_name: string; school: string; teacher: string; course: string; contact: string; note: string;
  room_id: number; weekday: number; start: number; end: number; plan: number; fee: Fee; parking: number;
  starts_on: string; ends_on: string; auto_extend: boolean;
  /** 期間：無期限（終了日なし・常に1年先まで自動で予定が入る）／終了日を決める */
  term: "endless" | "until";
};
const blank = (rooms: RoomRow[]): Form => ({
  student_name: "", school: "", teacher: "", course: "", contact: "", note: "", room_id: rooms[0]?.id ?? 0, weekday: 1,
  start: 16 * 60, end: 17 * 60, plan: 0, fee: emptyFee, parking: 0, starts_on: nowJST().date, ends_on: "", auto_extend: true, term: "endless",
});
const formOf = (l: LessonRow): Form => ({
  id: l.id, student_name: l.student_name, school: l.school ?? "", teacher: l.teacher ?? "", course: l.course ?? "", contact: l.contact ?? "",
  note: l.note ?? "", room_id: l.room_id, weekday: l.weekday, start: min(l.start_time), end: min(l.end_time), plan: l.plan_count ?? 0,
  fee: { fee: l.monthly_fee, rate: l.venue_rate, venue: l.venue_fee, last: null }, parking: l.parking,
  starts_on: l.starts_on, ends_on: l.ends_on ?? "", auto_extend: l.auto_extend, term: l.ends_on ? "until" : "endless",
});

/** 定期レッスン：一覧と登録・編集。登録すると1年分が「仮押さえ」になり、一般の予約画面では選べなくなる */
export default function LessonsTab({ rooms, skipped, attention, onChanged, onVenueFees }: {
  rooms: RoomRow[]; skipped: SkippedHold[];
  /** 売上 → 会場費（定期レッスン）を、その月（YYYY-MM）で開く */
  onVenueFees?: (month: string) => void;
  /** 「チェックの外し忘れ」の対象（今月・来月） */
  attention: Attention[]; onChanged: () => void;
}) {
  const [mode, setMode] = useState<"list" | "month">("list");
  const [month, setMonth] = useState(() => shift(nowJST().date.slice(0, 7), 1));
  const [list, setList] = useState<LessonRow[]>([]);
  const [editing, setEditing] = useState<Form | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const { data, error } = await fetchLessons();
    setError(error ? explain(error) : "");
    setList(data ?? []);
  }, []);
  useEffect(() => { load(); }, [load]);
  const room = (id: number) => rooms.find((r) => r.id === id)?.name ?? String(id);
  const reload = () => { load(); onChanged(); };
  const unset = (l: LessonRow) => l.venue_fee == null;   // 会場費がないときだけ「未設定」（月謝・プランは空でもよい）   // 月謝は未入力でもよい（会場費だけで運用する定期もある）
  // 終了済み（終了日が過ぎたもの）は、初期状態では一覧から隠す。月末の確定・会場費の請求は、終了済みの過去分も今までどおり扱う（list を使う）
  const today = nowJST().date;
  const [showEnded, setShowEnded] = useState(false);
  const isEnded = (l: LessonRow) => !!l.ends_on && l.ends_on < today;
  const endedCount = list.filter(isEnded).length;
  const baseList = list.filter((l) => !isEnded(l)).concat(showEnded ? list.filter(isEnded) : []);
  // 絞り込み（このタブを開いている間だけ。保存しない。登録・編集・削除のあとも保たれる）
  const [q, setQ] = useState("");
  const [fRoom, setFRoom] = useState("");        // "" ＝すべて
  const [fDay, setFDay] = useState("");          // "" ＝すべて、"0"〜"6"
  const [fTeacher, setFTeacher] = useState("");  // "" ＝すべて、"__none" ＝講師なし
  const filtering = q.trim() !== "" || fRoom !== "" || fDay !== "" || fTeacher !== "";
  const shownList = baseList.filter((l) =>
    matchesAll(q, l.student_name, l.school, l.course, l.teacher)
    && (fRoom === "" || l.room_id === Number(fRoom))
    && (fDay === "" || l.weekday === Number(fDay))
    && (fTeacher === "" || (fTeacher === "__none" ? !l.teacher : l.teacher === fTeacher)));
  const teacherNames = [...new Set(list.map((l) => l.teacher).filter((t): t is string => !!t))];
  const clearFilters = () => { setQ(""); setFRoom(""); setFDay(""); setFTeacher(""); };
  const selCls = "h-10 min-w-0 rounded-sm border border-neutral-300 bg-white px-2 text-sm outline-none focus:border-accent focus:ring-1 focus:ring-accent";

  return (
    <div className="space-y-4 px-4 py-4 md:px-0">
      <SectionTitle right={<Button variant="primary" className="h-9" onClick={() => setEditing(blank(rooms))} disabled={!rooms.length}>定期レッスンを登録</Button>}>
        定期レッスン
      </SectionTitle>
      <div className="flex" role="group" aria-label="表示の切り替え">
        {([["list", "一覧"], ["month", "月末の確定"]] as const).map(([k, label], i) => (
          <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)}
            className={`h-11 border border-neutral-300 px-5 text-sm ${i === 0 ? "rounded-l-sm" : "-ml-px rounded-r-sm"} ${mode === k ? "relative z-10 border-accent bg-accent-soft font-semibold text-accent" : "text-neutral-700"}`}>
            {label}
            {k === "month" && attention.length > 0 && <i aria-hidden className="ml-1.5 inline-block size-2 rounded-xs bg-red-600 align-middle" />}
          </button>
        ))}
      </div>
      {attention.length > 0 && (
        <div className="space-y-2" data-testid="attention">
          <Notice>
            チェックの外し忘れがあります：
            {attention.slice(0, 4).map((a) => `${list.find((l) => l.id === a.lessonId)?.student_name ?? `#${a.lessonId}`} ${monthLabel(a.month)}（${a.count}回／プラン月${a.plan}回）`).join("、")}
            {attention.length > 4 && ` ほか${attention.length - 4}件`}
            　行わない日の✓を外して、月末の確定をしてください。
          </Notice>
          {mode === "list" && <Button className="h-9" onClick={() => { setMonth(attention[0].month); setMode("month"); }}>月末の確定を開く</Button>}
        </div>
      )}
      {mode === "month" ? <LessonMonthView lessons={list} rooms={rooms} initialMonth={month} key={month} onChanged={reload} /> : <>
      <p className="text-xs text-neutral-500">登録すると、1年分の該当する曜日・時間が「仮押さえ」になり、一般の予約画面では選べなくなります（仮押さえは自動で1年先まで延びます）。</p>
      {error && <Notice>{error}</Notice>}
      {skipped.length > 0 && (
        <Notice>
          仮押さえを延ばせなかった日が {skipped.length}件 あります：
          {skipped.slice(0, 5).map((x) => `${list.find((l) => l.id === x.lesson)?.student_name ?? `#${x.lesson}`} ${fmtDate(x.day)}（${x.reason}）`).join("、")}
          {skipped.length > 5 && " ほか"}
        </Notice>
      )}

      <div className="sticky z-20 -mx-4 space-y-2 border-b border-neutral-200 bg-white px-4 pb-2 pt-2 md:mx-0 md:px-0" style={{ top: "var(--header-h, 0px)" }} data-testid="lesson-filter">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="生徒名・学校・コース・講師で検索" aria-label="定期レッスンを検索" className={inputCls} />
        <div className="grid grid-cols-3 gap-2">
          <select value={fRoom} onChange={(e) => setFRoom(e.target.value)} aria-label="部屋で絞り込む" className={selCls}>
            <option value="">部屋：すべて</option>
            {rooms.map((r) => <option key={r.id} value={r.id}>{zen(r.name)}</option>)}
          </select>
          <select value={fDay} onChange={(e) => setFDay(e.target.value)} aria-label="曜日で絞り込む" className={selCls}>
            <option value="">曜日：すべて</option>
            {ORDER.map((d) => <option key={d} value={d}>{WEEKDAYS[d]}曜</option>)}
          </select>
          <select value={fTeacher} onChange={(e) => setFTeacher(e.target.value)} aria-label="講師で絞り込む" className={selCls}>
            <option value="">講師：すべて</option>
            {teacherNames.map((t) => <option key={t} value={t}>{zen(t)}</option>)}
            <option value="__none">講師なし</option>
          </select>
        </div>
        <div className="flex h-6 items-center justify-between text-xs text-neutral-600">
          <span data-testid="lesson-count" className="tabular-nums">{shownList.length}件／全{baseList.length}件</span>
          {filtering && <button type="button" onClick={clearFilters} className="h-6 px-2 text-accent underline">クリア</button>}
        </div>
      </div>

      <ul className="divide-y divide-neutral-200 border-y border-neutral-200" aria-label="定期レッスン一覧">
        {shownList.map((l) => (
          <li key={l.id} data-ended={isEnded(l) || undefined} className={isEnded(l) ? "opacity-55" : ""}>
            <button type="button" onClick={() => setEditing(formOf(l))} className="grid w-full gap-x-3 gap-y-0.5 py-3 text-left md:grid-cols-[11rem_9rem_1fr_14rem] md:items-center">
              <span className="flex items-center gap-2 text-sm font-semibold">
                {zen(l.student_name)}
                {l.ends_on && <Badge>終了 {l.ends_on.slice(5).replace("-", "/")}</Badge>}
                {!l.ends_on && l.auto_extend && <Badge>無期限</Badge>}
                {unset(l) && <Badge tone="red">未設定</Badge>}
              </span>
              <span className="text-xs text-neutral-600 tabular-nums">毎週{WEEKDAYS[l.weekday]}曜　{fmtMin(min(l.start_time))}〜{fmtMin(min(l.end_time))}</span>
              <span className="text-xs text-neutral-600">{room(l.room_id)}　{l.teacher ? `${zen(l.teacher)}先生` : "講師なし"}{l.course ? `　${zen(l.course)}` : ""}</span>
              <span className="text-xs text-neutral-600 tabular-nums">
                {l.plan_count ? `月${l.plan_count}回` : "プランなし"}　{l.monthly_fee != null ? `月謝 ${yen(l.monthly_fee)}` : ""}
                {l.venue_fee != null ? `　会場費 ${yen(l.venue_fee)}${l.venue_rate != null ? `（${l.venue_rate}%）` : ""}` : ""}
                {l.parking > 0 ? `　駐車場 ${l.parking}台` : ""}
              </span>
            </button>
          </li>
        ))}
        {!shownList.length && !error && <li className="py-8 text-center text-sm text-neutral-500">{filtering && baseList.length ? "該当する定期レッスンがありません" : list.length ? "継続中の定期レッスンはありません" : "定期レッスンはまだありません"}</li>}
      </ul>
      {endedCount > 0 && (
        <Button className="h-10" aria-pressed={showEnded} onClick={() => setShowEnded((v) => !v)} data-testid="toggle-ended">
          {showEnded ? `終了したレッスンを隠す（${endedCount}件）` : `終了したレッスンを表示（${endedCount}件）`}
        </Button>
      )}

      </>}

      {editing && (
        <LessonSheet form={editing} rooms={rooms} onVenueFees={onVenueFees} onClose={() => setEditing(null)} onDone={() => { setEditing(null); reload(); }} />
      )}
    </div>
  );
}

function LessonSheet({ form: initial, rooms, onClose, onDone, onVenueFees }: { form: Form; rooms: RoomRow[]; onClose: () => void; onDone: () => void; onVenueFees?: (month: string) => void }) {
  const [f, setF] = useState<Form>(initial);
  const isNew = !f.id;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<PlanRow[] | null>(null);
  const [done, setDone] = useState<PlanRow[] | null>(null);
  const set = (p: Partial<Form>) => { setError(""); setPlan(null); setF((x) => ({ ...x, ...p })); };

  const payload = () => ({
    student_name: f.student_name.trim(), school: f.school.trim(), teacher: f.teacher, course: f.course.trim(), contact: f.contact.trim(), note: f.note.trim(),
    room_id: f.room_id, weekday: f.weekday, start_time: hhmm(f.start), end_time: hhmm(f.end),
    plan_count: f.plan || null, monthly_fee: f.fee.fee || null, venue_rate: f.fee.rate, venue_fee: f.fee.venue, parking: f.parking,
    starts_on: f.starts_on, ends_on: f.term === "until" ? (f.ends_on || null) : null, auto_extend: f.term === "endless" ? true : f.auto_extend,
  });
  const validate = () => {
    if (!f.student_name.trim()) return "生徒名を入力してください。";
    if (f.end <= f.start) return "終了は開始より後にしてください。";
    if (f.term === "until" && !f.ends_on) return "終了日を入れてください（決めないときは、「無期限」を選んでください）。";
    if (f.term === "until" && f.ends_on < f.starts_on) return "終了日は、開始日より後にしてください。";
    // 月謝は未入力（または 0）のままでもよい（音楽教室の担当者は、会場費だけを入れる）。月謝が入っているときだけ、会場費との比較をする
    if (f.fee.venue == null) return "会場費（%か金額）を入力してください。";
    if (f.fee.fee != null && f.fee.fee > 0 && f.fee.venue > f.fee.fee) return "会場費が月謝を超えています。";
    return "";
  };
  const share = teacherShare(f.fee);

  async function check(e: React.FormEvent) {
    e.preventDefault();
    const bad = validate();
    if (bad) return setError(bad);
    if (!isNew) return save();
    setBusy(true);
    const { data, error } = await supabase.rpc("create_lesson", { p_fields: payload(), p_dry_run: true });
    setBusy(false);
    if (error) return fail("確認", error);
    setPlan(data as PlanRow[]);
  }
  async function register() {
    setBusy(true);
    const { data, error } = await supabase.rpc("create_lesson", { p_fields: payload(), p_dry_run: false });
    setBusy(false);
    if (error) return fail("登録", error);
    setPlan(null); setDone(data as PlanRow[]);
  }
  async function save() {
    setBusy(true);
    const { error } = await supabase.rpc("update_lesson", { p_id: f.id, p_fields: payload() });
    setBusy(false);
    if (error) return fail("保存", error);
    onDone();
  }
  async function end() {
    const from = nowJST().date;
    if (!confirm(`「${f.student_name}」の定期レッスンを終了しますか？\n${fmtDate(from)} 以降の仮押さえ・予約はすべて削除され、枠は一般貸出に開放されます（過去の分は残ります）。`)) return;
    setBusy(true);
    const { data, error } = await supabase.rpc("end_lesson", { p_id: f.id, p_from: from });
    setBusy(false);
    if (error) return fail("終了", error);
    alert(`${data ?? 0}件の予約を削除し、枠を開放しました。`);
    onDone();
  }

  if (done) {
    const ng = done.filter((r) => !r.ok);
    return (
      <BottomSheet wide onClose={onDone} label="登録結果">
        <div className="space-y-4 pt-1">
          <h2 className="text-xl font-bold">定期レッスンを登録しました</h2>
          <p className="text-sm tabular-nums">仮押さえ {done.length - ng.length}件{ng.length > 0 && <span className="text-red-700">　作れなかった日 {ng.length}件</span>}</p>
          {ng.length > 0 && <SkipList rows={ng} />}
          {done.some((r) => r.ok && r.reason) && <WarnList rows={done.filter((r) => r.ok && r.reason)} />}
          <Button variant="primary" className="w-full md:w-auto" onClick={onDone}>閉じる</Button>
        </div>
      </BottomSheet>
    );
  }

  return (
    <BottomSheet wide onClose={onClose} label={isNew ? "定期レッスンの登録" : "定期レッスンの編集"}>
      <form noValidate onSubmit={check} className="space-y-5 pt-1">
        <h2 className="text-xl font-bold">{isNew ? "定期レッスンの登録" : "定期レッスンの編集"}</h2>

        <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label="生徒名（必須）" className="col-span-2"><input value={f.student_name} maxLength={50} onChange={(e) => set({ student_name: e.target.value })} className={inputCls} /></Field>
          <Field label="学校名" className="col-span-2"><input value={f.school} maxLength={50} onChange={(e) => set({ school: e.target.value })} className={inputCls} /></Field>
          <Field label="講師"><TeacherSelect value={f.teacher} onChange={(v) => set({ teacher: v })} /></Field>
          <Field label="コース"><input value={f.course} maxLength={40} onChange={(e) => set({ course: e.target.value })} className={inputCls} /></Field>
          <Field label="連絡先" className="col-span-2"><input value={f.contact} maxLength={60} inputMode="tel" onChange={(e) => set({ contact: e.target.value })} className={inputCls} /></Field>
        </section>

        <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {isNew ? (
            <>
              <Field label="部屋" className="col-span-2 md:col-span-1">
                <select value={f.room_id} onChange={(e) => set({ room_id: Number(e.target.value) })} className={inputCls}>
                  {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}{r.is_public ? "" : "（非公開）"}</option>)}
                </select>
              </Field>
              <Field label="曜日" className="col-span-2 md:col-span-1">
                <select aria-label="曜日" value={f.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })} className={inputCls}>
                  {ORDER.map((w) => <option key={w} value={w}>{WEEKDAYS[w]}曜日</option>)}
                </select>
              </Field>
              <Field label="開始"><TimeSelect label="開始時刻" value={f.start} onChange={(m) => set({ start: m, end: Math.max(m + 5, m + (f.end - f.start)) })} from={6 * 60} to={23 * 60 + 55} step={5} /></Field>
              <Field label="終了"><TimeSelect label="終了時刻" value={f.end} onChange={(m) => set({ end: m })} from={6 * 60 + 5} to={24 * 60} step={5} /></Field>
              <Field label="開始日" hint="この日以降の最初の該当曜日から"><input type="date" value={f.starts_on} onChange={(e) => e.target.value && set({ starts_on: e.target.value })} className={`${inputCls} tabular-nums`} /></Field>
            </>
          ) : (
            <p className="col-span-2 text-sm md:col-span-4">
              <span className="text-neutral-500">曜日・時間・部屋　</span>
              <b className="tabular-nums">毎週{WEEKDAYS[f.weekday]}曜 {fmtMin(f.start)}〜{fmtMin(f.end)}　{rooms.find((r) => r.id === f.room_id)?.name}</b>
              <span className="block text-xs text-neutral-500">曜日・時間・部屋を変えるときは、この定期を終了して新しく登録してください（臨時の1回だけの変更は②で追加します）。</span>
            </p>
          )}
        </section>

        <section className="space-y-2" data-testid="term-section">
          <p className="text-sm font-semibold text-neutral-700">期間</p>
          <div role="radiogroup" aria-label="期間" className="flex flex-wrap gap-x-6 gap-y-2">
            <label className="flex items-center gap-2 text-[15px]"><input type="radio" name="term" value="endless" checked={f.term === "endless"} onChange={() => set({ term: "endless", auto_extend: true })} className="size-5 accent-[#2f55c4]" />無期限</label>
            <label className="flex items-center gap-2 text-[15px]"><input type="radio" name="term" value="until" checked={f.term === "until"} onChange={() => set({ term: "until" })} className="size-5 accent-[#2f55c4]" />終了日を決める</label>
          </div>
          {f.term === "until" ? (
            <Field label="終了日"><input aria-label="終了日" type="date" value={f.ends_on} min={f.starts_on} onChange={(e) => set({ ends_on: e.target.value })} className={`${inputCls} max-w-56 tabular-nums`} /></Field>
          ) : (
            <p className="text-xs leading-relaxed text-neutral-600" data-testid="term-note">無期限：常に1年先まで、自動で予定が入ります。やめるときは「この定期を終了」か、削除の「この回以降」を使います。</p>
          )}
          {!isNew && f.term === "until" && !!initial.ends_on && f.ends_on !== initial.ends_on && f.ends_on > initial.ends_on && (
            <p className="text-xs text-neutral-500">終了日を先に延ばしたときは、延ばした分の予定は、「無期限」にするか、新しく登録して入れてください。</p>
          )}
        </section>

        <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label="プラン（月の回数）" hint="決めなくてもかまいません（任意）">
            <select aria-label="プラン" value={f.plan} onChange={(e) => set({ plan: Number(e.target.value) })} className={inputCls}>
              <option value={0}>決めない（任意）</option>
              {[2, 3, 4].map((n) => <option key={n} value={n}>月{n}回</option>)}
            </select>
          </Field>
          <Field label="月謝（円）" hint="空でもかまいません。会場費だけでも保存できます">
            <input aria-label="月謝" type="number" min={0} inputMode="numeric" value={f.fee.fee ?? ""} onChange={(e) => set({ fee: setMonthly(f.fee, num(e.target.value)) })} className={`${inputCls} tabular-nums`} />
          </Field>
          <Field label="会場費（%）" hint="月謝に対する割合">
            <input aria-label="会場費（%）" type="number" min={0} max={100} step="0.01" inputMode="decimal" value={f.fee.rate ?? ""} onChange={(e) => set({ fee: setRate(f.fee, num(e.target.value)) })} className={`${inputCls} tabular-nums`} />
          </Field>
          <Field label="会場費（円）" hint="どちらか一方を入れるともう一方が自動計算されます">
            <input aria-label="会場費（円）" type="number" min={0} inputMode="numeric" value={f.fee.venue ?? ""} onChange={(e) => set({ fee: setVenue(f.fee, num(e.target.value)) })} className={`${inputCls} tabular-nums`} />
          </Field>
          <Field label="駐車場（台）" hint="前後の余白を含めて、合計が上限を超えると、確認の一覧で警告を出します（登録はできます）">
            <input aria-label="駐車場" type="number" min={0} max={20} inputMode="numeric" value={f.parking} onChange={(e) => set({ parking: Number(e.target.value) })} className={`${inputCls} tabular-nums`} />
          </Field>
          {share != null && <p className="col-span-2 self-end pb-2 text-xs text-neutral-600 tabular-nums md:col-span-3">講師の手取り（目安）：{yen(f.fee.fee ?? 0)} − 会場費 {yen(f.fee.venue ?? 0)} ＝ <b>{yen(share)}</b></p>}
          <Field label="備考" className="col-span-2 md:col-span-4"><textarea rows={2} maxLength={500} value={f.note} onChange={(e) => set({ note: e.target.value })} className={`${inputCls} h-auto py-2`} /></Field>
        </section>

        {error && <Notice>{error}</Notice>}

        {plan && (
          <div className="space-y-3 border border-neutral-200 p-3" data-testid="lesson-plan">
            <p className="text-sm font-semibold tabular-nums">
              毎週{WEEKDAYS[f.weekday]}曜 {fmtMin(f.start)}〜{fmtMin(f.end)}：仮押さえできる {plan.filter((r) => r.ok).length}件
              {plan.some((r) => !r.ok) && <span className="text-red-700">　作れない {plan.filter((r) => !r.ok).length}件</span>}
            </p>
            {plan.some((r) => !r.ok) && <SkipList rows={plan.filter((r) => !r.ok)} />}
            {plan.some((r) => r.ok && r.reason) && <WarnList rows={plan.filter((r) => r.ok && r.reason)} />}
            <Button variant="primary" disabled={busy || !plan.some((r) => r.ok)} onClick={register}>{busy ? "登録中…" : `${plan.filter((r) => r.ok).length}件を仮押さえして登録する`}</Button>
          </div>
        )}

        <div className="flex flex-wrap gap-2 border-t border-neutral-200 pt-4">
          {!plan && <Button type="submit" variant="primary" disabled={busy} className="min-w-32">{busy ? "処理中…" : isNew ? "1年分を確認" : "保存"}</Button>}
          <Button onClick={onClose}>閉じる</Button>
          {!isNew && onVenueFees && (
            <Button onClick={() => { const m = nowJST().date.slice(0, 7); onClose(); onVenueFees(m); }}>この月（{Number(nowJST().date.slice(5, 7))}月）の会場費を直す</Button>
          )}
          {!isNew && <Button variant="danger" className="md:ml-auto" onClick={end}>この定期を終了</Button>}
        </div>
      </form>
    </BottomSheet>
  );
}

/** 登録はできるが、注意が要る日（駐車場が上限を超える日など）。ok のまま、reason に警告の文が入る */
function WarnList({ rows }: { rows: PlanRow[] }) {
  return (
    <div data-testid="plan-warn">
      <p className="mb-1 text-sm font-semibold text-amber-800">注意（登録はできます）：{rows.length}日</p>
      <ul className="divide-y divide-amber-200 border-y border-amber-300 bg-amber-50 text-sm" aria-label="注意の日">
        {rows.map((r) => (
          <li key={r.day} className="flex gap-3 px-2 py-1.5"><span className="w-28 shrink-0 tabular-nums">{fmtDate(r.day)}</span><span className="text-amber-900">{r.reason}</span></li>
        ))}
      </ul>
    </div>
  );
}

function SkipList({ rows }: { rows: PlanRow[] }) {
  return (
    <ul className="divide-y divide-neutral-200 border-y border-neutral-200 text-sm" aria-label="作れない日">
      {rows.map((r) => (
        <li key={r.day} className="flex gap-3 py-1.5"><span className="w-28 shrink-0 tabular-nums">{fmtDate(r.day)}</span><span className="text-neutral-600">{r.reason}{(r.reason ?? "").startsWith("重複") && <span className="block text-xs text-neutral-500">この時間には、定期レッスンがすでに2件、または定期レッスン以外の予約が入っています（定期レッスンは同じ部屋・同じ時間に2件まで）</span>}</span></li>
      ))}
    </ul>
  );
}

