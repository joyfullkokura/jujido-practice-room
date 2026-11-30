"use client";
import { useCallback, useEffect, useState } from "react";
import { nowJST } from "@/lib/date";
import { attention, shift, type Attention } from "@/lib/lessonMonth";
import { fetchLessonSettings, fetchLessons, fetchLessonSessions, type LessonRow } from "@/lib/admin";
import { monthDays } from "@/lib/stats";

/** 「チェックの外し忘れ」の対象を読み込む（管理画面を開いたとき・確定したあと） */
export function useLessonAttention(enabled: boolean) {
  const [items, setItems] = useState<Attention[]>([]);
  const [lessons, setLessons] = useState<LessonRow[]>([]);
  const reload = useCallback(async () => {
    const today = nowJST().date;
    const m = today.slice(0, 7);
    const [l, s, cfg] = await Promise.all([
      fetchLessons(),
      fetchLessonSessions(monthDays(m)[0], monthDays(shift(m, 1)).at(-1)!),
      fetchLessonSettings(),
    ]);
    if (l.error || s.error) return;
    setLessons(l.data ?? []);
    setItems(attention(l.data ?? [], s.data ?? [], today, cfg.lesson_warn_from_day));
  }, []);
  useEffect(() => { if (enabled) reload(); }, [enabled, reload]);
  return { items, lessons, reload };
}
