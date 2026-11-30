"use client";
import { useEffect, useState } from "react";
import { fetchTeachers, type TeacherRow } from "@/lib/admin";
import { inputCls } from "@/components/ui";

/** 講師名をリストから選ぶ（講師マスタ。停止中の講師は新しく選べないが、すでに入っている名前は残る） */
export default function TeacherSelect({ value, onChange, label = "講師" }: { value: string; onChange: (v: string) => void; label?: string }) {
  const [list, setList] = useState<TeacherRow[]>([]);
  useEffect(() => { fetchTeachers().then(({ data }) => setList(data ?? [])); }, []);
  const names = list.filter((t) => t.active).map((t) => t.name);
  const opts = value && !names.includes(value) ? [value, ...names] : names;
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
      <option value="">（選ばない）</option>
      {opts.map((n) => <option key={n} value={n}>{n}</option>)}
    </select>
  );
}
