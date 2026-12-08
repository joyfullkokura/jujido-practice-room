"use client";
import { fail } from "@/components/FailDialog";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { explain, fetchTeachers, type TeacherRow } from "@/lib/admin";
import { Button, Field, Notice, SectionTitle, inputCls } from "@/components/ui";

/** 講師マスタ：予約・定期レッスンの「講師」はここからリストで選ぶ。辞めた講師は「使う」を外す（過去の予約の名前は残る） */
export default function TeachersTab() {
  const [list, setList] = useState<TeacherRow[]>([]);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const load = useCallback(async () => {
    const { data, error } = await fetchTeachers();
    setError(error ? explain(error) : "");
    setList(data ?? []);
  }, []);
  useEffect(() => { load(); }, [load]);
  const edit = (id: number, p: Partial<TeacherRow>) => setList((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setInfo("");
    const n = name.trim();
    if (!n) return;
    const { error } = await supabase.from("teachers").insert({ name: n, sort_order: (list.at(-1)?.sort_order ?? 0) + 1 });
    if (error) return fail("保存", error, error.code === "23505" ? "同じ名前の講師がすでにいます。" : undefined);
    setName(""); load();
  }
  async function save(t: TeacherRow) {
    setError(""); setInfo("");
    const { error } = await supabase.from("teachers").update({ name: t.name.trim(), active: t.active, sort_order: t.sort_order }).eq("id", t.id);
    if (error) return fail("保存", error, error.code === "23505" ? "同じ名前の講師がすでにいます。" : undefined);
    setInfo(`「${t.name}」を保存しました。`); load();
  }

  return (
    <div className="space-y-4 px-4 py-4 md:px-0">
      <SectionTitle>講師</SectionTitle>
      <form onSubmit={add} className="flex items-end gap-2 md:max-w-md">
        <Field label="講師を追加" className="flex-1"><input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} className={inputCls} /></Field>
        <Button type="submit" variant="primary">追加</Button>
      </form>
      {error && <Notice>{error}</Notice>}
      {info && <Notice tone="info">{info}</Notice>}
      <ul className="divide-y divide-neutral-200 border-y border-neutral-200" aria-label="講師一覧">
        {list.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-3 py-2.5">
            <input aria-label="講師名" value={t.name} maxLength={40} onChange={(e) => edit(t.id, { name: e.target.value })} className={`${inputCls} max-w-56`} />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={t.active} onChange={(e) => edit(t.id, { active: e.target.checked })} className="size-5 accent-[#2f55c4]" />使う</label>
            <Button className="h-9" onClick={() => save(t)}>保存</Button>
          </li>
        ))}
        {!list.length && !error && <li className="py-6 text-center text-sm text-neutral-500">講師はまだ登録されていません</li>}
      </ul>
    </div>
  );
}
