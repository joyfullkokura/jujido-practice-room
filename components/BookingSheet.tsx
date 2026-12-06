"use client";
import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { clearRemembered, loadRemembered, saveRemembered } from "@/lib/remember";
import { addMyBooking, clearMyBookings } from "@/lib/myBookings";
import { LINE_ADD_URL, lineHref, perPerson } from "@/lib/shop";
import { fmtDate, fromISO, toISO } from "@/lib/date";
import { fmtLen, fmtMin, type Room, type Selection } from "@/lib/types";
import { STEP, endOptions, maxEnd, moveStart, startOptions, type Busy } from "@/lib/slots";
import BottomSheet from "@/components/BottomSheet";
import { PARKING_BUSY_MSG, PARKING_LINE_MSG, touchesBusy, type Span } from "@/lib/publicLesson";

type Props = {
  selection: Selection;
  /** その部屋・その日の「予約できない時間帯」 */
  busy: Busy[];
  range: { open: number; close: number };
  room: Room;
  source: string | null;
  onChange: (sel: Selection) => void;
  onClose: () => void;
  onBooked: () => void;
  /** 駐車場が利用できない時間帯（定期レッスンの台数が多い時間）。読めないときは null（案内を出さない） */
  parkingBusy?: Span[] | null;
  /** 入口から2階までの行き方（写真があるときだけ渡される） */
  onGuide?: () => void;
  /** お客さん向けの確認メール（customer_mail_enabled）が使えるか。false のときは、メールアドレスの欄を出さない */
  customerMail?: boolean;
  /** 取り消せる期限（利用開始の何分前まで。-1＝取り消し不可）。読めないときは null（案内を出さない） */
  cancelDeadlineMin?: number | null;
};

const input = "h-12 w-full rounded-sm border border-neutral-300 bg-white px-3 text-[17px] outline-none placeholder:text-neutral-400 focus:border-accent focus:ring-1 focus:ring-accent";
const labelCls = "mb-1.5 block text-sm font-semibold text-neutral-700";
const PRESETS = [30, 60, 90, 120, 180];

export default function BookingSheet({ selection, busy, range, room, source, onChange, onClose, onBooked, parkingBusy = null, onGuide, customerMail = false, cancelDeadlineMin = null }: Props) {
  // この端末に覚えた名前・連絡先・人数を最初から入れる（サーバーには送らない。使えない環境では空のまま）
  const saved = useRef(loadRemembered());
  const [name, setName] = useState(saved.current?.name ?? "");
  const [contact, setContact] = useState(saved.current?.contact ?? "");
  const [email, setEmail] = useState(saved.current?.email ?? "");
  const [remember, setRemember] = useState(true);
  const [school, setSchool] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [people, setPeople] = useState(saved.current?.people ?? 1);
  const maxPeople = room.capacity ?? 10;
  const [done, setDone] = useState<{ sel: Selection; room: Room; price: number | null; people: number; code: string | null; deadline: string | null; mailed: boolean } | null>(null);
  const startMs = Date.parse(toISO(selection.date, selection.start));
  // 取り消せない時間の予約：取り消し不可の設定（-1）、または、選んだ開始時刻が、取り消せる期限（開始の◯分前）をすでに過ぎている
  const cannotCancel = cancelDeadlineMin != null && (cancelDeadlineMin === -1 || startMs - cancelDeadlineMin * 60_000 <= Date.now());
  const [copied, setCopied] = useState<"" | "ok" | "ng">("");
  const [canShare, setCanShare] = useState(false);
  useEffect(() => { setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function"); }, []);
  const [price, setPrice] = useState<number | null>(null);
  const { start, end } = selection;
  const len = end - start;

  const starts = startOptions(busy, range);
  const ends = endOptions(busy, start, range);
  const okStart = (m: number) => starts.some((o) => o.m === m && o.ok);
  const okEnd = (m: number) => ends.some((o) => o.m === m && o.ok);
  /** 開始を変える（終了は「開始の30分後〜3時間後、かつ次の予約の直前まで」に自動で収める） */
  const setStart = (m: number) => { const r = moveStart(busy, m, len); if (r) onChange({ ...selection, ...r }); };
  /** − / ＋ はちょうど15分ずつ（ほかの予約を飛び越えない） */
  const prevS = okStart(start - STEP) ? start - STEP : null;
  const nextS = okStart(start + STEP) ? start + STEP : null;

  useEffect(() => setError(""), [selection.date, start, end, selection.roomId]);

  // 料金（税込）：有料の設定のときだけ DB の public_quote が金額を返す。無料・取得できないときは表示しない
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const { data, error } = await supabase.rpc("public_quote", {
        p_room_id: selection.roomId, p_start_at: toISO(selection.date, start), p_end_at: toISO(selection.date, end), p_people: people });
      if (live) setPrice(!error && typeof data === "number" ? data : null);
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [selection.roomId, selection.date, start, end, people]);
  // 部屋の定員より多ければ定員に
  useEffect(() => setPeople((n) => Math.min(n, maxPeople)), [maxPeople]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError("名前を入力してください");
    setSending(true);
    setError("");
    const { data: created, error } = await supabase.rpc("create_reservation_v2", {
      p_room_id: selection.roomId,
      p_start_at: toISO(selection.date, start), p_end_at: toISO(selection.date, end),
      p_name: name, p_school: school, p_source: source, p_people: people, p_contact: contact.trim() || null,
      p_email: customerMail && email.trim() ? email.trim() : null,
    });
    setSending(false);
    if (!error) {
      // 「この端末に覚える」にチェックがあれば保存、なければ消す（どちらも、この端末の中だけ）
      if (remember) saveRemembered({ name: name.trim(), contact: contact.trim(), people, email: customerMail ? email.trim() : "" }); else clearRemembered();
      // 取り消しコード（この応答で1回だけ返る）。「この端末に覚える」にチェックがあるときだけ、この端末に保存する（共用の端末で、ほかの人に取り消されないように）
      const row = (Array.isArray(created) ? created[0] : null) as { cancel_code?: string | null; cancel_allowed?: boolean; cancel_deadline?: string | null } | null;
      // 取り消せるのは、サーバーが許し、かつ、期限（開始の◯分前）をまだ過ぎていないとき。過ぎていれば、リンクも期限も出さない
      const code = row?.cancel_allowed && row.cancel_code && row.cancel_deadline && Date.parse(row.cancel_deadline) > Date.now() ? row.cancel_code : null;
      if (remember && code) addMyBooking({ code, start_at: toISO(selection.date, start), end_at: toISO(selection.date, end), room: room.name, people, deadline: row?.cancel_deadline ?? null });
      // 完了画面の料金は、予約した内容で取り直す（人数・時間を変えた直後でも古い金額を出さない）
      const q = await supabase.rpc("public_quote", {
        p_room_id: selection.roomId, p_start_at: toISO(selection.date, start), p_end_at: toISO(selection.date, end), p_people: people });
      setDone({ sel: selection, room, price: !q.error && typeof q.data === "number" ? q.data : null, people, code, deadline: code ? (row?.cancel_deadline ?? null) : null, mailed: customerMail && !!email.trim() });
      onBooked();
      return;
    }
    if (error.code === "23P01" || error.code === "23505") setError("選んだ時間に、ちょうど別の予約が入りました。別の時間を選んでください。");
    else if (error.code === "23514") setError("名前と学校名は50文字以内、連絡先とメールアドレスは100文字以内で入力してください。");
    else if (error.code === "P0001") setError(error.message);
    else setError("予約できませんでした。通信状況を確認して、もう一度お試しください。");
  }

  return (
    <BottomSheet onClose={onClose} label="予約フォーム">
      {done ? (
        <div className="relative pt-2">
          {/* 鳥が飛び立つ（約1秒の CSS。動きを減らす設定では止まる）。予約内容は先に出し、鳥は右上に重ねるだけ */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/bird.png" alt="" aria-hidden width={240} height={167} loading="lazy" fetchPriority="low" data-testid="done-bird"
            className="animate-bird pointer-events-none absolute top-0 right-0 w-20" />
          <p className="text-sm font-semibold text-accent">予約が完了しました</p>
          <h2 className="mt-1 text-xl font-bold">ご予約内容</h2>
          <dl className="mt-4 divide-y divide-neutral-200 border-y border-neutral-200 text-[17px]">
            <Row k="日付" v={fmtDate(done.sel.date)} />
            <Row k="時間" v={`${fmtMin(done.sel.start)}〜${fmtMin(done.sel.end)}（${fmtLen(done.sel.end - done.sel.start)}）`} />
            <Row k="部屋" v={done.room.name} />
            <Row k="人数" v={`${done.people}人`} />
            {done.price != null && <Row k="料金" v={`${yen(done.price)}（税込）`} />}
            {done.price != null && !done.room.is_hall && (() => {
              const pp = perPerson(done.price, done.people);
              return pp && <Row k="1人あたり" v={`${pp.exact ? "" : "約 "}${yen(pp.amount)}（税込${pp.exact ? "" : "・端数は切り上げ"}）`} />;
            })()}
          </dl>
          {!done.code && <div className="mt-5 space-y-2 border-l-2 border-neutral-400 bg-neutral-50 px-3 py-2.5 text-[15px] text-neutral-800" data-testid="no-cancel-notice">
              <p>この予約は、取り消しができません。ご都合が悪くなったときは、お店にご連絡ください。</p>
              {lineHref(LINE_ADD_URL) && <a href={lineHref(LINE_ADD_URL)!} target="_blank" rel="noopener noreferrer" data-testid="no-cancel-line" className="inline-block text-sm font-semibold text-accent underline underline-offset-4">公式LINE 友だち追加</a>}
            </div>}
          {done.code && (() => {
            const url = `${window.location.origin}/cancel#${done.code}`;
            const dl = done.deadline ? fromISO(done.deadline) : null;
            const copy = async () => {
              try { await navigator.clipboard.writeText(url); setCopied("ok"); }
              catch {
                try { const el = document.querySelector<HTMLInputElement>('[data-testid="cancel-link"]'); el?.select(); setCopied(document.execCommand("copy") ? "ok" : "ng"); } catch { setCopied("ng"); }
              }
            };
            return (
              <div className="mt-5 space-y-2 border border-neutral-200 p-4" data-testid="cancel-link-box">
                <p className="font-semibold">予約の確認・取り消しページ</p>
                <input readOnly value={url} aria-label="予約の確認・取り消しページのリンク" data-testid="cancel-link" onFocus={(e) => e.currentTarget.select()}
                  className="h-11 w-full rounded-sm border border-neutral-300 bg-neutral-50 px-2 text-xs" />
                <div className="flex gap-2">
                  <button type="button" onClick={copy} data-testid="cancel-copy" className="h-11 flex-1 rounded-sm border border-neutral-300 text-sm font-semibold active:bg-neutral-100">このページのリンクをコピー</button>
                  {canShare && <button type="button" data-testid="cancel-share" onClick={() => { navigator.share({ title: "予約の確認・取り消しページ", url }).catch(() => {}); }}
                    className="h-11 flex-1 rounded-sm border border-neutral-300 text-sm font-semibold active:bg-neutral-100">共有</button>}
                </div>
                {copied === "ok" && <p className="text-xs text-accent" role="status" data-testid="cancel-copied">コピーしました</p>}
                {copied === "ng" && <p className="text-xs text-red-700" role="status">コピーできませんでした。上のリンクを長押しして、コピーしてください。</p>}
                {dl && <p className="text-sm tabular-nums" data-testid="cancel-deadline">取り消せる期限：{fmtDate(dl.date)} {fmtMin(dl.min)} まで</p>}
                <p className="text-xs leading-relaxed text-red-800">このリンクを知っている人は、予約を取り消せます。人に見せないでください。スクリーンショットなどで残しておくと、あとで見られます。</p>
              </div>
            );
          })()}
          {done.mailed && <p className="mt-3 text-sm text-neutral-700" data-testid="mailed">確認メールをお送りします（届かないときは、迷惑メールのフォルダもご確認ください）。</p>}
          {lineHref(LINE_ADD_URL) && (
            <div className="mt-5 border border-neutral-200 p-4" data-testid="line-invite">
              <p className="text-[15px] leading-relaxed">公式LINEの友だちになっておくと、キャンセルなどのご連絡がLINEで届きます</p>
              <a href={lineHref(LINE_ADD_URL)!} target="_blank" rel="noopener noreferrer" data-testid="line-add"
                className="mt-3 flex h-12 w-full items-center justify-center rounded-sm border border-accent bg-accent text-base font-semibold text-white active:bg-[#2647a8]">友だち追加</a>
            </div>
          )}
          <button onClick={onClose} className="mt-6 h-12 w-full rounded-sm border border-neutral-300 text-base font-semibold text-neutral-800 active:bg-neutral-100">
            閉じる
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="pt-1">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-xl font-bold tabular-nums">{fmtDate(selection.date)}</h2>
            <button type="button" onClick={onClose} className="text-sm text-neutral-500">閉じる</button>
          </div>
          <p className="mt-1 flex items-center gap-2 text-[15px] text-neutral-700">
            <i className="size-2 rounded-xs" style={{ background: room.color }} />{room.name}
            {room.capacity ? <span className="text-sm text-neutral-500">定員 {room.capacity}人</span> : null}
          </p>
          {room.instruments && <p className="mt-1 text-sm text-neutral-500">{room.instruments}</p>}
          {room.description && <p className="mt-1 text-sm text-neutral-500">{room.description}</p>}

          {/* 時間：リストから直接選ぶ／− ＋ で15分ずつ */}
          <div className="mt-5">
            <span className={labelCls}>時間<span className="ml-2 text-xs font-normal text-neutral-500 tabular-nums">{fmtLen(len)}</span></span>
            <div className="divide-y divide-neutral-200 rounded-sm border border-neutral-300">
              <TimeRow label="開始" value={start} options={starts} onSelect={setStart}
                onMinus={() => prevS != null && setStart(prevS)} minusOk={prevS != null}
                onPlus={() => nextS != null && setStart(nextS)} plusOk={nextS != null} />
              <TimeRow label="終了" value={end} options={ends} onSelect={(m) => onChange({ ...selection, end: m })}
                onMinus={() => onChange({ ...selection, end: end - STEP })} minusOk={okEnd(end - STEP)}
                onPlus={() => onChange({ ...selection, end: end + STEP })} plusOk={okEnd(end + STEP)} />
            </div>
            <div className="mt-2 grid grid-cols-5 gap-px overflow-hidden rounded-sm border border-neutral-300 bg-neutral-300">
              {PRESETS.map((p) => {
                const ok = okEnd(start + p), active = len === p;
                return (
                  <button key={p} type="button" disabled={!ok} aria-pressed={active}
                    onClick={() => onChange({ ...selection, end: start + p })}
                    className={`h-10 text-sm tabular-nums ${active ? "bg-accent-soft font-semibold text-accent" : ok ? "bg-white text-neutral-700" : "bg-neutral-50 text-neutral-300"}`}>
                    {p < 60 ? `${p}分` : `${p / 60}時間`}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-xs text-neutral-500 tabular-nums">
              この開始時刻なら {fmtMin(maxEnd(busy, start))} まで延ばせます
            </p>
          </div>

          <label className="mt-5 block">
            <span className={labelCls}>人数{room.capacity ? <span className="ml-2 text-xs font-normal text-neutral-500">定員 {room.capacity}人</span> : null}</span>
            <select aria-label="人数" value={people} onChange={(e) => setPeople(Number(e.target.value))} className={`${input} tabular-nums`}>
              {Array.from({ length: maxPeople }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}人</option>)}
            </select>
          </label>

          <label className="mt-4 block">
            <span className={labelCls}>名前<span className="ml-1 text-xs font-normal text-red-600">必須</span></span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={50} autoComplete="name"
              className={input} placeholder="十字 太郎" />
          </label>
          {customerMail && (
            <label className="mt-4 block">
              <span className={labelCls}>メールアドレス<span className="ml-1 text-xs font-normal text-neutral-500">任意</span></span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={100} autoComplete="email" inputMode="email"
                className={input} placeholder="example@example.com" aria-describedby="email-hint" />
              <span id="email-hint" className="mt-1 block text-xs text-neutral-500">予約の確認と、取り消しのリンクをお送りします（任意）</span>
            </label>
          )}
          <label className="mt-4 block">
            <span className={labelCls}>連絡先（電話番号 または LINEの名前）<span className="ml-1 text-xs font-normal text-neutral-500">任意</span></span>
            <input value={contact} onChange={(e) => setContact(e.target.value)} maxLength={100} autoComplete="tel" inputMode="text"
              className={input} placeholder="090-1234-5678 または LINE の名前" aria-describedby="contact-hint" />
            <span id="contact-hint" className="mt-1 block text-xs text-neutral-500">お店からのご連絡用（電話番号、または、公式LINEの友だちならLINEの名前）。お店の人だけが見られます。</span>
          </label>
          <div className="mt-3 flex items-start gap-2 text-sm text-neutral-700">
            <input id="remember" type="checkbox" checked={remember} className="mt-0.5 size-5 shrink-0 accent-[#2f55c4]" data-testid="remember"
              onChange={(e) => { setRemember(e.target.checked); if (!e.target.checked) { clearRemembered(); clearMyBookings(); } }} />
            <div><label htmlFor="remember">この端末に覚える</label><p className="text-xs text-neutral-500">名前・連絡先・人数{customerMail ? "・メールアドレス" : ""}と、予約の確認・取り消しページのリンクを、この端末の中にだけ保存します。次から入力を省け、「あなたの予約」から取り消せます（外すと消えます。共用の端末では、チェックを外してください）</p></div>
          </div>
          <label className="mt-4 block">
            <span className={labelCls}>学校名</span>
            <input value={school} onChange={(e) => setSchool(e.target.value)} maxLength={50}
              className={input} placeholder="○○中学校" />
          </label>

          {price != null && (
            <p className="mt-5 flex items-baseline justify-between border-y border-neutral-200 py-3" data-testid="public-price">
              <span className="text-sm text-neutral-600">料金（税込）</span>
              <span className="text-xl font-bold tabular-nums">{yen(price)}</span>
            </p>
          )}
          {price != null && !room.is_hall && (() => {
            const pp = perPerson(price, people);
            return pp && (
              <p className="mt-1.5 text-right text-sm tabular-nums text-neutral-700" data-testid="per-person">
                1人あたり{pp.exact ? " " : "約 "}<b>{yen(pp.amount)}</b>（税込{pp.exact ? "" : "・端数は切り上げ"}）
              </p>
            );
          })()}

          {parkingBusy && (
            <p data-testid="parking-msg" className={`mt-4 border-l-2 px-3 py-2 text-[15px] ${touchesBusy(parkingBusy, start, end)
              ? "border-red-600 bg-red-50 text-red-800" : "border-neutral-400 bg-neutral-50 text-neutral-700"}`}>
              {touchesBusy(parkingBusy, start, end) ? PARKING_BUSY_MSG : PARKING_LINE_MSG}
            </p>
          )}

          {onGuide && (
            <p className="mt-4"><button type="button" onClick={onGuide} data-testid="guide-link-sheet" className="text-sm font-semibold text-accent underline underline-offset-4">入口から2階までの行き方を見る</button></p>
          )}

          {error && <p className="mt-4 border-l-2 border-red-600 bg-red-50 px-3 py-2 text-[15px] text-red-800" role="alert">{error}</p>}

          {cannotCancel && <div className="mt-4 space-y-2 border-l-2 border-neutral-400 bg-neutral-50 px-3 py-2.5 text-[15px] text-neutral-800" data-testid="no-cancel-notice">
              <p>この予約は、取り消しができません。ご都合が悪くなったときは、お店にご連絡ください。</p>
              {lineHref(LINE_ADD_URL) && <a href={lineHref(LINE_ADD_URL)!} target="_blank" rel="noopener noreferrer" data-testid="no-cancel-line" className="inline-block text-sm font-semibold text-accent underline underline-offset-4">公式LINE 友だち追加</a>}
            </div>}

          <button type="submit" disabled={sending}
            className="mt-6 h-12 w-full rounded-sm bg-accent text-base font-semibold text-white tabular-nums active:bg-[#2647a8] disabled:opacity-60">
            {sending ? "予約しています…" : `${fmtMin(start)}〜${fmtMin(end)}（${fmtLen(len)}）で予約する`}
          </button>
        </form>
      )}
    </BottomSheet>
  );
}

/** 開始／終了の1行：− [時刻リスト] ＋ 。選べない時刻はグレー（disabled） */
function TimeRow({ label, value, options, onSelect, onMinus, onPlus, minusOk, plusOk }: {
  label: string; value: number; options: { m: number; ok: boolean }[]; onSelect: (m: number) => void;
  onMinus: () => void; onPlus: () => void; minusOk: boolean; plusOk: boolean;
}) {
  const btn = "flex size-12 shrink-0 items-center justify-center text-xl text-neutral-700 active:bg-neutral-100 disabled:text-neutral-300";
  return (
    <div className="flex items-center">
      <span className="w-12 shrink-0 pl-3 text-sm text-neutral-500">{label}</span>
      <button type="button" aria-label={`${label}を15分早く`} disabled={!minusOk} onClick={onMinus} className={`${btn} border-x border-neutral-200`}>−</button>
      <div className="relative h-12 min-w-0 flex-1">
        <select aria-label={`${label}時刻`} value={value} onChange={(e) => onSelect(Number(e.target.value))}
          className="h-full w-full cursor-pointer appearance-none bg-transparent text-center text-2xl font-semibold tabular-nums outline-none focus:bg-accent-soft [text-align-last:center]">
          {options.map((o) => (
            <option key={o.m} value={o.m} disabled={!o.ok} className={o.ok ? "text-neutral-900" : "text-neutral-300"}>
              {fmtMin(o.m)}{o.ok ? "" : "（×）"}
            </option>
          ))}
        </select>
        <svg className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-neutral-400" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <path d="M3 4.5 6 7.5l3-3" />
        </svg>
      </div>
      <button type="button" aria-label={`${label}を15分遅く`} disabled={!plusOk} onClick={onPlus} className={`${btn} border-l border-neutral-200`}>＋</button>
    </div>
  );
}

const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex py-3">
      <dt className="w-20 shrink-0 text-sm text-neutral-500">{k}</dt>
      <dd className="font-medium tabular-nums">{v}</dd>
    </div>
  );
}
