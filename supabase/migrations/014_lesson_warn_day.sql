-- 014: 「チェックの外し忘れ」の警告を出し始める日を設定で変えられるようにする
-- Supabase の SQL Editor に貼って Run。既存のデータは変わりません。何度実行しても同じ結果になります。
--
-- 来月分の定期レッスンの実施日が未確定（仮押さえが残り、回数がプランと合わない）のとき、毎月この日から警告を出す。
-- 既定は20日。月によって日数が違うので、1〜28日の範囲にする。
alter table shop_settings add column if not exists lesson_warn_from_day int not null default 20
  check (lesson_warn_from_day between 1 and 28);
grant update (lesson_warn_from_day) on shop_settings to authenticated;
