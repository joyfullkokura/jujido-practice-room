"use client";
import { fail } from "@/components/FailDialog";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { DEFAULT_LESSON_SETTINGS, explain, fetchLessonSettings, type LessonSettings } from "@/lib/admin";
import { Button, Field, Notice, SectionTitle, inputCls } from "@/components/ui";

/** 定期レッスンまわりの設定：前後の余白（分）・駐車場の上限・一般画面で「利用できません」に切り替える台数 */
export default function LessonSettingsTab() {
  const [s, setS] = useState<LessonSettings>(DEFAULT_LESSON_SETTINGS);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  useEffect(() => { fetchLessonSettings().then(setS); }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setInfo("");
    if (s.lesson_buffer_min % 15 !== 0) return setError("前後の余白は15分単位にしてください。");
    if (!(s.lesson_warn_from_day >= 1 && s.lesson_warn_from_day <= 28)) return setError("警告を出し始める日は 1〜28 日の間にしてください。");
    const { error } = await supabase.from("shop_settings").update({
      lesson_buffer_min: s.lesson_buffer_min, parking_limit: s.parking_limit, parking_notice_threshold: s.parking_notice_threshold,
      lesson_warn_from_day: s.lesson_warn_from_day }).eq("id", 1);
    if (error) return fail("設定の保存", error);
    setInfo("保存しました。これから登録・保存する予約の判定に使われます（すでに入っている予約は変わりません）。");
  }
  const num = (k: keyof LessonSettings, label: string, hint: string, step = 1) => (
    <Field label={label} hint={hint}>
      <input aria-label={label} type="number" min={0} step={step} inputMode="numeric" value={s[k]} onChange={(e) => setS({ ...s, [k]: Number(e.target.value) })} className={`${inputCls} tabular-nums`} />
    </Field>
  );
  return (
    <div className="space-y-4 px-4 py-4 md:px-0">
      <SectionTitle>定期レッスン・駐車場の設定</SectionTitle>
      <form onSubmit={save} className="space-y-4 md:max-w-xl">
        {num("lesson_buffer_min", "定期レッスンの前後の余白（分）", "遅刻や準備のための時間。一般の予約画面では選べず、駐車場の利用時間にも含めます（管理画面では詰めて登録できます）", 15)}
        {num("parking_limit", "駐車場の上限（台）", "時間が重なる定期レッスンの台数の合計がこれを超える登録は、できません")}
        {num("parking_notice_threshold", "一般画面で「利用できません」に切り替える台数", "この台数を超える時間帯は「駐車場は混雑している可能性が高いため利用できません。」、以下なら「LINEでお問い合わせください」と案内します")}
        {num("lesson_warn_from_day", "来月分の「チェックの外し忘れ」を出し始める日（毎月）", "来月の実施日が未確定で、回数がプランと合わないとき、毎月この日から警告します（1〜28日。今月分は常に警告します）")}
        {error && <Notice>{error}</Notice>}
        {info && <Notice tone="info">{info}</Notice>}
        <Button type="submit" variant="primary" className="w-full md:w-auto">保存</Button>
      </form>
    </div>
  );
}
