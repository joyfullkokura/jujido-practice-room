"use client";
import { fail } from "@/components/FailDialog";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { fmtDate, fromISO, toISO } from "@/lib/date";
import { fmtMin } from "@/lib/types";
import { explain } from "@/lib/admin";
import { PURPOSES, isNear, type AbsenceRow, type Purpose, type Run, type VisitRow } from "@/lib/shopRow";
import BottomSheet from "@/components/BottomSheet";
import { Badge, Button, Field, Notice, TimeSelect, inputCls } from "@/components/ui";

const ROW_H = 84;
export { ROW_H };

/** 予約表の一番上「一般来店」の行の中身：駐車場の帯・不在の帯・来店予定の印（名前は出さず、時刻と件数だけ） */
export function ShopRowContent({ date, open, px, runs, limit, absences, groups, onAbsence, onGroup }: {
  date: string; open: number; px: number; runs: Run[]; limit: number; absences: AbsenceRow[];
  groups: { min: number; items: VisitRow[] }[];
  onAbsence: (a: AbsenceRow) => void; onGroup: (g: { min: number; items: VisitRow[] }) => void;
}) {
  const x = (m: number) => (m - open) * px;
  return (
    <>
      {runs.map((r) => {
        const total = r.lesson + r.visit, near = isNear(r, limit);
        return (
          <div key={r.start} data-run data-near={near || undefined}
            title={`${fmtMin(r.start)}〜${fmtMin(r.end)}　定期レッスン ${r.lesson}台${r.visit ? `＋来店予定 ${r.visit}台` : ""}（上限 ${limit}台）`}
            className={`absolute top-1 flex h-5 items-center justify-center overflow-hidden text-[11px] font-semibold tabular-nums ${near ? "text-red-800 outline outline-1 -outline-offset-1 outline-red-600" : "text-neutral-800"}`}
            style={{ left: x(r.start), width: (r.end - r.start) * px, background: near ? "rgba(220,38,38,0.18)" : `rgba(47,85,196,${(0.1 + 0.5 * Math.min(1, total / limit)).toFixed(2)})` }}>
            {r.lesson === 0 ? <span className="text-neutral-600">来{r.visit}</span> : <>{r.lesson}{r.visit > 0 && <span className="text-neutral-600">＋{r.visit}</span>}</>}
          </div>
        );
      })}
      {absences.map((a) => {
        const s = fromISO(a.start_at), e = fromISO(a.end_at);
        const start = s.date < date ? 0 : s.min, end = e.date > date ? 24 * 60 : e.min;   // この日にかかる分だけ
        return (
          <button key={a.id} type="button" data-absence={a.id} onClick={() => onAbsence(a)}
            className="absolute top-7 h-6 overflow-hidden whitespace-nowrap rounded-xs border border-amber-500 bg-amber-100 px-1.5 text-left text-[11px] font-semibold text-amber-900 tabular-nums"
            style={{ left: x(start), width: Math.max(24, (end - start) * px) }}
            title={`${a.staff_name} 不在 ${fmtMin(start)}〜${fmtMin(end)}${a.reason ? `（${a.reason}）` : ""}`}>
            {/* 横スクロールで左端が部屋名の列の下に隠れても、文字は部屋名のすぐ右に残す */}
            <span className="sticky inline-block" style={{ left: "calc(var(--tl-label) + 6px)" }}>
              {a.staff_name} 不在 {fmtMin(start)}〜{fmtMin(end)}{a.reason ? `　${a.reason}` : ""}
            </span>
          </button>
        );
      })}
      {groups.map((g) => (
        <button key={g.min} type="button" data-visit-mark={g.min} onClick={() => onGroup(g)}
          className="absolute top-[3.75rem] flex h-6 items-center gap-1 border-l-2 border-accent bg-white px-1.5 text-[11px] font-semibold text-accent tabular-nums"
          style={{ left: x(g.min) }}>
          {fmtMin(g.min)}頃 {g.items.length}件
        </button>
      ))}
    </>
  );
}

/** 新規のとき、フォームの上に置く「来店予定／不在」の切り替え（押すと、もう一方のフォームに替わる） */
function KindSwitch({ now, onSwitch }: { now: "visit" | "absence"; onSwitch: () => void }) {
  const cls = (on: boolean) => `h-10 flex-1 border px-3 text-sm font-semibold ${on ? "border-accent bg-accent text-white" : "border-neutral-300 bg-white text-neutral-700"}`;
  return (
    <div role="group" aria-label="登録する内容" className="flex">
      <button type="button" aria-pressed={now === "visit"} className={`${cls(now === "visit")} rounded-l-xs`} onClick={() => now !== "visit" && onSwitch()}>来店予定</button>
      <button type="button" aria-pressed={now === "absence"} className={`${cls(now === "absence")} -ml-px rounded-r-xs`} onClick={() => now !== "absence" && onSwitch()}>不在</button>
    </div>
  );
}

/* ───────────── 来店予定（一覧・追加・編集・削除） ───────────── */
const STAYS = Array.from({ length: 24 }, (_, i) => (i + 1) * 15);
const stayLabel = (m: number) => (m < 60 ? `${m}分` : m % 60 === 0 ? `${m / 60}時間` : `${Math.floor(m / 60)}時間${m % 60}分`);

export function VisitSheet({ date, minute, items, staff, stay, onSwitch, onClose, onSaved }: {
  date: string; minute: number; items: VisitRow[]; staff: string; stay?: number | null; onSwitch?: () => void; onClose: () => void; onSaved: () => void;
}) {
  // 同じ時刻に来店予定があれば一覧から、なければ最初から入力画面
  const [mode, setMode] = useState<"list" | { edit: VisitRow | null }>(items.length ? "list" : { edit: null });
  if (mode === "list") {
    return (
      <BottomSheet onClose={onClose} label="来店予定">
        <div className="space-y-4 pt-1">
          <div>
            <p className="text-sm font-semibold text-accent">来店予定（お客さんには表示されません）</p>
            <h2 className="text-xl font-bold tabular-nums">{fmtDate(date)} {fmtMin(minute)}頃　{items.length}件</h2>
          </div>
          <ul className="divide-y divide-neutral-200 border-y border-neutral-200" aria-label="この時刻の来店予定">
            {items.map((v) => (
              <li key={v.id} className="space-y-1 py-3 text-sm">
                <p className="flex flex-wrap items-center gap-2 text-base font-semibold">{v.name}<Badge>{PURPOSES[v.purpose]}</Badge></p>
                <p className="text-neutral-600">{v.contact || "連絡先なし"}　お車：{v.cars > 0 ? `あり・${v.cars}台` : "なし"}{v.stay_minutes ? `　在店 約${stayLabel(v.stay_minutes)}` : ""}</p>
                {v.note && <p className="text-neutral-600">備考：{v.note}</p>}
                <p className="text-xs text-neutral-500">受付担当：{v.staff || "—"}</p>
                <Button className="mt-1 h-9" onClick={() => setMode({ edit: v })}>編集</Button>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => setMode({ edit: null })}>この時刻に追加</Button>
            <Button onClick={onClose}>閉じる</Button>
          </div>
        </div>
      </BottomSheet>
    );
  }
  return <VisitForm date={date} minute={minute} visit={mode.edit} staff={staff} stay={stay} onSwitch={onSwitch} onClose={items.length ? () => setMode("list") : onClose} onSaved={onSaved} />;
}

function VisitForm({ date, minute, visit, staff, stay: initStay, onSwitch, onClose, onSaved }: {
  date: string; minute: number; visit: VisitRow | null; staff: string; stay?: number | null; onSwitch?: () => void; onClose: () => void; onSaved: () => void;
}) {
  const at = visit ? fromISO(visit.visit_at) : null;
  const [d, setD] = useState(at?.date ?? date);
  const [min, setMin] = useState(at?.min ?? minute);
  const [name, setName] = useState(visit?.name ?? "");
  const [contact, setContact] = useState(visit?.contact ?? "");
  const [purpose, setPurpose] = useState<Purpose>(visit?.purpose ?? "other");
  const [cars, setCars] = useState(visit?.cars ?? 0);
  const [stay, setStay] = useState<number | null>(visit ? visit.stay_minutes : (initStay ?? null));
  const [note, setNote] = useState(visit?.note ?? "");
  const [who, setWho] = useState(visit?.staff ?? staff);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError("名前を入力してください。");
    setBusy(true); setError("");
    const body = { visit_at: toISO(d, min), name: name.trim(), contact: contact.trim() || null, purpose, cars, stay_minutes: stay,
      note: note.trim() || null, staff: who.trim() || null };
    const { error } = visit ? await supabase.from("visits").update(body).eq("id", visit.id) : await supabase.from("visits").insert(body);
    setBusy(false);
    if (error) return fail("保存", error);
    onSaved();
  }
  async function remove() {
    if (!visit || !confirm(`${visit.name} さんの来店予定を削除しますか？`)) return;
    const { error } = await supabase.from("visits").update({ deleted_at: new Date().toISOString() }).eq("id", visit.id);
    if (error) return fail("削除", error);
    onSaved();
  }

  return (
    <BottomSheet onClose={onClose} label={visit ? "来店予定の編集" : "来店予定の追加"}>
      <form onSubmit={save} className="space-y-4 pt-1">
        {!visit && onSwitch && <KindSwitch now="visit" onSwitch={onSwitch} />}
        <div>
          <p className="text-sm font-semibold text-accent">来店予定（お客さんには表示されません）</p>
          <h2 className="text-xl font-bold">{visit ? "来店予定の編集" : "来店予定の追加"}</h2>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="日付"><input type="date" value={d} onChange={(e) => e.target.value && setD(e.target.value)} className={`${inputCls} tabular-nums`} /></Field>
          <Field label="来店予定の時刻（頃）"><TimeSelect label="来店予定の時刻" value={min} onChange={setMin} from={6 * 60} to={23 * 60 + 45} /></Field>
        </div>
        <Field label="名前（必須）"><input aria-label="来店者の名前" value={name} maxLength={50} onChange={(e) => setName(e.target.value)} className={inputCls} /></Field>
        <Field label="連絡先"><input aria-label="来店者の連絡先" value={contact} maxLength={60} inputMode="tel" onChange={(e) => setContact(e.target.value)} className={inputCls} /></Field>
        <Field label="来店の目的">
          <select aria-label="来店の目的" value={purpose} onChange={(e) => setPurpose(e.target.value as Purpose)} className={inputCls}>
            {(Object.keys(PURPOSES) as Purpose[]).map((k) => <option key={k} value={k}>{PURPOSES[k]}</option>)}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="お車の利用">
            <select aria-label="お車の利用" value={cars > 0 ? "yes" : "no"} onChange={(e) => setCars(e.target.value === "yes" ? Math.max(1, cars) : 0)} className={inputCls}>
              <option value="no">なし</option><option value="yes">あり</option>
            </select>
          </Field>
          {cars > 0 && (
            <Field label="台数"><input aria-label="お車の台数" type="number" min={1} max={20} inputMode="numeric" value={cars} onChange={(e) => setCars(Math.min(20, Math.max(1, Number(e.target.value) || 1)))} className={`${inputCls} tabular-nums`} /></Field>
          )}
        </div>
        <Field label="おおよその在店時間（任意）" hint="入れないと、来店時刻から60分として駐車場の目安に数えます">
          <select aria-label="おおよその在店時間" value={stay ?? ""} onChange={(e) => setStay(e.target.value === "" ? null : Number(e.target.value))} className={inputCls}>
            <option value="">指定なし</option>
            {STAYS.map((m) => <option key={m} value={m}>{stayLabel(m)}</option>)}
          </select>
        </Field>
        <Field label="備考"><input aria-label="来店予定の備考" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>
        <Field label="受付担当"><input aria-label="来店予定の受付担当" value={who} maxLength={40} onChange={(e) => setWho(e.target.value)} className={inputCls} /></Field>
        {error && <Notice>{error}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={busy}>{busy ? "保存中…" : "保存"}</Button>
          <Button onClick={onClose}>閉じる</Button>
          {visit && <Button variant="danger" className="sm:ml-auto" onClick={remove}>削除</Button>}
        </div>
      </form>
    </BottomSheet>
  );
}

/* ───────────── 不在（追加・編集・削除） ───────────── */
export function AbsenceSheet({ date, absence, teachers, from, onSwitch, onClose, onSaved }: {
  date: string; absence: AbsenceRow | null; teachers: string[]; from?: { start: number; end: number }; onSwitch?: () => void; onClose: () => void; onSaved: () => void;
}) {
  const s = absence ? fromISO(absence.start_at) : null, e = absence ? fromISO(absence.end_at) : null;
  const [d, setD] = useState(s?.date ?? date);
  const [start, setStart] = useState(s?.min ?? from?.start ?? 13 * 60);
  const [end, setEnd] = useState(e ? (e.date > (s?.date ?? d) ? 24 * 60 : e.min) : (from?.end ?? 15 * 60));
  const [staff, setStaff] = useState(absence?.staff_name ?? "");
  const [reason, setReason] = useState(absence?.reason ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setError(""), [d, start, end]);

  async function save(ev: React.FormEvent) {
    ev.preventDefault();
    if (!staff.trim()) return setError("担当者の名前を入力してください。");
    if (end <= start) return setError("終了は開始より後にしてください。");
    setBusy(true); setError("");
    const body = { staff_name: staff.trim(), start_at: toISO(d, start), end_at: toISO(d, end), reason: reason.trim() || null };
    const { error } = absence ? await supabase.from("absences").update(body).eq("id", absence.id) : await supabase.from("absences").insert(body);
    setBusy(false);
    if (error) return fail("保存", error);
    onSaved();
  }
  async function remove() {
    if (!absence || !confirm(`${absence.staff_name} さんの不在を削除しますか？`)) return;
    const { error } = await supabase.from("absences").update({ deleted_at: new Date().toISOString() }).eq("id", absence.id);
    if (error) return fail("削除", error);
    onSaved();
  }

  return (
    <BottomSheet onClose={onClose} label={absence ? "不在の編集" : "不在の追加"}>
      <form onSubmit={save} className="space-y-4 pt-1">
        {!absence && onSwitch && <KindSwitch now="absence" onSwitch={onSwitch} />}
        <div>
          <p className="text-sm font-semibold text-accent">不在（お客さんには表示されません）</p>
          <h2 className="text-xl font-bold">{absence ? "不在の編集" : "不在の追加"}</h2>
        </div>
        <Field label="担当者（必須）">
          <input aria-label="不在の担当者" list="absence-staff" value={staff} maxLength={40} onChange={(ev) => setStaff(ev.target.value)} className={inputCls} />
          <datalist id="absence-staff">{teachers.map((t) => <option key={t} value={t} />)}</datalist>
        </Field>
        <Field label="日付"><input type="date" value={d} onChange={(ev) => ev.target.value && setD(ev.target.value)} className={`${inputCls} tabular-nums`} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="開始"><TimeSelect label="不在の開始時刻" value={start} onChange={(m) => { setStart(m); if (end <= m) setEnd(Math.min(24 * 60, m + 60)); }} from={6 * 60} to={23 * 60 + 45} /></Field>
          <Field label="終了"><TimeSelect label="不在の終了時刻" value={end} onChange={setEnd} from={6 * 60 + 15} to={24 * 60} /></Field>
        </div>
        <Field label="理由（任意）"><input aria-label="不在の理由" value={reason} maxLength={40} placeholder="例：外出・納品" onChange={(ev) => setReason(ev.target.value)} className={inputCls} /></Field>
        {error && <Notice>{error}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={busy}>{busy ? "保存中…" : "保存"}</Button>
          <Button onClick={onClose}>閉じる</Button>
          {absence && <Button variant="danger" className="sm:ml-auto" onClick={remove}>削除</Button>}
        </div>
      </form>
    </BottomSheet>
  );
}
