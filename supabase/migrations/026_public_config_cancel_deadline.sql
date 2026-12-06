-- 026: 予約画面が、取り消せる期限（cancel_deadline_min）を読めるようにする（public_config に足す）
-- Supabase の SQL Editor に貼って Run。既存のデータは変わりません。何度実行しても同じ結果になります。
--
-- ・予約フォームは、選んだ開始時刻が、取り消せる期限（利用開始の◯分前）をすでに過ぎているとき、または取り消し不可の設定（-1）のとき、
--   「この予約は、取り消しができません。ご都合が悪くなったときは、お店にご連絡ください。」と案内する
-- ・公開してよい設定だけを返す：お客さん向けメールのスイッチ（customer_mail）・取り消しができるか（cancel_enabled）・取り消せる期限（分。cancel_deadline_min）
--   （期限の数値は、お客さんに見せてよい情報。そのほかの設定は、これまでどおり一般の人には読めない）

create or replace function public.public_config() returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'customer_mail', coalesce((select customer_mail_enabled from notify_settings where id = 1), false),
    'cancel_enabled', coalesce((select cancel_deadline_min from shop_settings where id = 1), 120) <> -1,
    'cancel_deadline_min', coalesce((select cancel_deadline_min from shop_settings where id = 1), 120))
$$;
revoke execute on function public.public_config() from public;
grant execute on function public.public_config() to anon, authenticated;
