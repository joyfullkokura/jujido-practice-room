"use client";
import { fail } from "@/components/FailDialog";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { explain } from "@/lib/admin";
import { NOTICE_MAX, checkNotice, type NoticeRow } from "@/lib/notices";
import { Button, Field, Notice, SectionTitle, inputCls } from "@/components/ui";

const COLS = "id, body, link_url, sort_order, active, created_at";

/** お知らせ：一般の予約画面の一番上に出す短い文。何本でも登録でき、表示する／しないの切り替え、並び順、任意のリンク先（https:// のみ） */
export default function NoticesTab() {
  const [list, setList] = useState<NoticeRow[]>([]);
  const [body, setBody] = useState("");
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const load = useCallback(async () => {
    const { data, error } = await supabase.from("notices").select(COLS).order("sort_order").order("id");
    setError(error ? explain(error) : "");
    setList((data as NoticeRow[]) ?? []);
  }, []);
  useEffect(() => { load(); }, [load]);
  const edit = (id: number, p: Partial<NoticeRow>) => setList((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setInfo("");
    const bad = checkNotice(body, link);
    if (bad) return setError(bad);
    const { error } = await supabase.from("notices").insert({ body: body.trim(), link_url: link.trim() || null, sort_order: (list.at(-1)?.sort_order ?? 0) + 1, active: true }).select("id");
    if (error) return fail("追加", error);
    setBody(""); setLink(""); setInfo("お知らせを追加しました。"); load();
  }
  async function save(n: NoticeRow) {
    setError(""); setInfo("");
    const bad = checkNotice(n.body, n.link_url ?? "");
    if (bad) return setError(bad);
    const { error } = await supabase.from("notices").update({ body: n.body.trim(), link_url: (n.link_url ?? "").trim() || null, active: n.active }).eq("id", n.id);
    if (error) return fail("保存", error);
    setInfo(`「${n.body.trim()}」を保存しました。`); load();
  }
  async function toggle(n: NoticeRow, active: boolean) {
    setError(""); setInfo("");
    edit(n.id, { active });
    const { error } = await supabase.from("notices").update({ active }).eq("id", n.id);
    if (error) { fail("表示の切り替え", error); return load(); }
    setInfo(active ? "表示するようにしました。" : "表示しないようにしました。"); load();
  }
  async function move(i: number, dir: -1 | 1) {
    const a = list[i], b = list[i + dir];
    if (!a || !b) return;
    setError(""); setInfo("");
    // 並び順の番号を入れ替える（同じ番号のときも入れ替わるよう、全体を 1,2,3… に振り直す）
    const order = list.map((x) => x.id);
    order[i] = b.id; order[i + dir] = a.id;
    const results = await Promise.all(order.map((id, k) => supabase.from("notices").update({ sort_order: k + 1 }).eq("id", id)));
    const err = results.find((r) => r.error)?.error;
    if (err) fail("並べ替え", err);
    load();
  }
  async function remove(n: NoticeRow) {
    if (!confirm(`「${n.body}」を削除しますか？`)) return;
    const { error } = await supabase.from("notices").delete().eq("id", n.id);
    if (error) return fail("削除", error);
    setInfo("削除しました。"); load();
  }

  return (
    <div className="space-y-4 px-4 py-4 md:px-0">
      <SectionTitle>お知らせ</SectionTitle>
      <p className="text-sm text-neutral-600">一般の予約画面の一番上に出ます。複数あるときは、5秒ごとに切り替わります（1本だけなら固定）。文は全角{NOTICE_MAX}字までです。</p>
      <form onSubmit={add} noValidate className="grid gap-3 md:max-w-xl">
        <Field label={`お知らせの文（${NOTICE_MAX}字まで）`}><input value={body} onChange={(e) => setBody(e.target.value)} className={inputCls} /></Field>
        <Field label="リンク先（任意。https:// で始まるもの。LINE など）"><input value={link} inputMode="url" onChange={(e) => setLink(e.target.value)} className={inputCls} /></Field>
        <div><Button type="submit" variant="primary">追加</Button></div>
      </form>
      {error && <Notice>{error}</Notice>}
      {info && <Notice tone="info">{info}</Notice>}
      <ul className="divide-y divide-neutral-200 border-y border-neutral-200" aria-label="お知らせ一覧">
        {list.map((n, i) => (
          <li key={n.id} data-notice={n.id} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <input aria-label="お知らせの文" value={n.body} onChange={(e) => edit(n.id, { body: e.target.value })} className={`${inputCls} min-w-0 flex-1 basis-64`} />
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={n.active} onChange={(e) => toggle(n, e.target.checked)} className="size-5 accent-[#2f55c4]" />表示する</label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input aria-label="リンク先" placeholder="リンク先（任意）" value={n.link_url ?? ""} inputMode="url" onChange={(e) => edit(n.id, { link_url: e.target.value })} className={`${inputCls} min-w-0 flex-1 basis-64`} />
              <Button className="h-9 px-3" aria-label="上へ" disabled={i === 0} onClick={() => move(i, -1)}>↑</Button>
              <Button className="h-9 px-3" aria-label="下へ" disabled={i === list.length - 1} onClick={() => move(i, 1)}>↓</Button>
              <Button className="h-9" onClick={() => save(n)}>保存</Button>
              <Button className="h-9" onClick={() => remove(n)}>削除</Button>
            </div>
          </li>
        ))}
        {!list.length && !error && <li className="py-6 text-center text-sm text-neutral-500">お知らせはまだありません（0本のときは、画面に何も出ません）</li>}
      </ul>
    </div>
  );
}
