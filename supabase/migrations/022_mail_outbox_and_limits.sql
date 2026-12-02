-- 022: 予約が入ったときのメール通知（送信待ちの記録）と、いたずら対策（先に取れる日数・同じ接続元からの件数）
-- Supabase の SQL Editor に貼って Run。既存の予約・教室・料金・写真・変更履歴は消えません。何度実行しても同じ結果になります。
--
-- ■ メール通知のしくみ（Resend のキーがなくても、記録までは動く。送信は設定を入れてから）
--   1. 一般の予約（create_reservation）が成功すると、同じ処理の中で mail_outbox（送信待ちの記録）に1行入る。
--      管理画面から入れた予約は create_reservation を通らないので、記録されない（メールは来ない）
--   2. 通知がオンで、送り先（宛先・Edge Function の URL・合言葉）がそろっていれば、pg_net で Edge Function（notify-reservation）を呼ぶ
--      → Edge Function が Resend で送る。Resend のキーは Edge Function の Secrets にだけ置く（DB・コードには置かない）
--   3. 呼び出しの結果は、1分ごとの定期実行（pg_cron の mail_outbox_sweep）が pg_net の応答から読み取って「送信済み／失敗」にする。
--      失敗は 5分後・10分後に自動で再送（最大3回）。それでもだめなら管理画面の「再送」ボタン（mail_outbox_retry）
--   4. 記録・呼び出しのどこで失敗しても、予約は必ず成功する（例外を握って、予約には影響させない）
--   5. 1時間に送るメールの上限（既定20通）を超えたら、メールは止める（記録は「止めた」として残り、管理画面に出す。予約は通る）
--   6. 名前が __TEST__ の予約（権限テスト）は、通知がオンでも送らない
-- ■ 合言葉（Edge Function を呼ぶときの確認用）は Vault に入れる（このファイルには書かない）：
--     select vault.create_secret('ここに自分で決めた長い合言葉', 'notify_webhook_secret');
--   同じ合言葉を、Edge Function の Secrets（WEBHOOK_SECRET）にも入れる
-- ■ いたずら対策：shop_settings に max_days_ahead（先に取れる日数。既定60）・ip_limit_hour（同じ接続元から1時間に10件）・ip_limit_day（1日20件）

-- ───────── 1. 拡張（使えない環境でも、この migration は止まらない） ─────────
do $$ begin create extension if not exists pg_net; exception when others then raise notice 'pg_net を有効にできませんでした（Database → Extensions で有効にしてください）: %', sqlerrm; end $$;
do $$ begin create extension if not exists pg_cron; exception when others then raise notice 'pg_cron を有効にできませんでした（Database → Extensions で有効にしてください）: %', sqlerrm; end $$;

-- ───────── 2. いたずら対策の設定 ─────────
alter table shop_settings add column if not exists max_days_ahead int not null default 60 check (max_days_ahead between 1 and 36500);
alter table shop_settings add column if not exists ip_limit_hour int not null default 10 check (ip_limit_hour between 1 and 100000);
alter table shop_settings add column if not exists ip_limit_day  int not null default 20 check (ip_limit_day between 1 and 100000);
grant update (max_days_ahead, ip_limit_hour, ip_limit_day) on shop_settings to authenticated;

-- 一般の予約の件数（接続元ごと。IP そのものは持たず、ハッシュだけ。2日で消える）。誰にも読ませない（関数だけが使う）
create table if not exists booking_attempts (
  id      bigserial primary key,
  ip_hash text not null,
  at      timestamptz not null default now()
);
create index if not exists booking_attempts_idx on booking_attempts (ip_hash, at);
alter table booking_attempts enable row level security;
revoke all on booking_attempts from anon, authenticated;

-- 接続元（Cloudflare が付ける cf-connecting-ip、なければ x-real-ip。書き換えられる x-forwarded-for は使わない）
create or replace function public._client_ip() returns text
language sql stable security definer set search_path = public
as $$
  select nullif(btrim(coalesce(
    nullif(current_setting('request.headers', true), '')::json->>'cf-connecting-ip',
    nullif(current_setting('request.headers', true), '')::json->>'x-real-ip')), '')
$$;
revoke execute on function public._client_ip() from public, anon, authenticated;

-- ───────── 3. メール通知の設定（管理者だけ） ─────────
create table if not exists notify_settings (
  id             int primary key default 1 check (id = 1),
  enabled        boolean not null default false,   -- 通知のオン・オフ（最初はオフ。送り先をそろえてからオンにする）
  to_email       text check (to_email is null or (char_length(to_email) <= 200 and to_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  from_email     text not null default '十字堂 予約通知 <onboarding@resend.dev>' check (char_length(from_email) <= 200),
  subject_prefix text not null default '[テスト]' check (char_length(subject_prefix) <= 30),   -- 件名の頭（本番では空にする）
  max_per_hour   int  not null default 20 check (max_per_hour between 1 and 1000),             -- 1時間に送れるメールの上限
  function_url   text check (function_url is null or function_url ~ '^https://[^\s]+$'),       -- Edge Function（notify-reservation）の URL
  admin_url      text not null default 'https://jujido-practice-room.vercel.app/admin' check (admin_url ~ '^https://[^\s]+$')
);
insert into notify_settings (id) values (1) on conflict do nothing;
alter table notify_settings enable row level security;
revoke all on notify_settings from anon, authenticated;
grant select on notify_settings to authenticated;
grant update (enabled, to_email, from_email, subject_prefix, max_per_hour, function_url, admin_url) on notify_settings to authenticated;
drop policy if exists "admins read notify settings" on notify_settings;
drop policy if exists "admins update notify settings" on notify_settings;
create policy "admins read notify settings" on notify_settings for select to authenticated using (is_admin());
create policy "admins update notify settings" on notify_settings for update to authenticated using (is_admin()) with check (is_admin());
drop trigger if exists notify_settings_audit on notify_settings;
create trigger notify_settings_audit after update on notify_settings for each row execute function public.write_audit();

-- ───────── 4. 送信待ちの記録（管理者が読める。書き込みは下の関数だけ） ─────────
create table if not exists mail_outbox (
  id             bigserial primary key,
  reservation_id bigint references reservations(id) on delete set null,
  subject        text not null default '',
  payload        jsonb not null default '{}',
  status         text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'throttled', 'disabled', 'test')),
  attempts       int not null default 0,
  error          text,
  request_id     bigint,
  next_try_at    timestamptz,
  created_at     timestamptz not null default now(),
  sent_at        timestamptz
);
create index if not exists mail_outbox_created_idx on mail_outbox (created_at desc);
alter table mail_outbox enable row level security;
revoke all on mail_outbox from anon, authenticated;
grant select on mail_outbox to authenticated;
drop policy if exists "admins read mail outbox" on mail_outbox;
create policy "admins read mail outbox" on mail_outbox for select to authenticated using (is_admin());

-- ───────── 5. 記録をつくる／送る／結果を読む ─────────
create or replace function public._dispatch_mail(p_id bigint) returns void
language plpgsql security definer set search_path = public
as $$
declare
  n notify_settings; o mail_outbox; v_secret text; v_req bigint;
begin
  select * into o from mail_outbox where id = p_id for update;
  if o.id is null or o.status <> 'pending' then return; end if;
  select * into n from notify_settings where id = 1;
  if n.to_email is null or n.function_url is null then
    update mail_outbox set status = 'failed', error = '送り先（宛先・Edge Function の URL）が設定されていません', next_try_at = null, attempts = attempts + 1 where id = o.id;
    return;
  end if;
  begin
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'notify_webhook_secret';
  exception when others then v_secret := null;
  end;
  if v_secret is null then
    update mail_outbox set status = 'failed', error = '合言葉（Vault の notify_webhook_secret）が設定されていません', next_try_at = null, attempts = attempts + 1 where id = o.id;
    return;
  end if;
  begin
    select net.http_post(
      url := n.function_url,
      body := jsonb_build_object('id', o.id, 'to', n.to_email, 'from', n.from_email, 'subject', o.subject, 'payload', o.payload),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', v_secret),
      timeout_milliseconds := 10000) into v_req;
    update mail_outbox set status = 'sending', request_id = v_req, attempts = attempts + 1, next_try_at = null, error = null where id = o.id;
  exception when others then
    update mail_outbox set status = 'failed', attempts = attempts + 1, error = '送信の呼び出しに失敗しました：' || left(sqlerrm, 200),
           next_try_at = case when attempts + 1 < 3 then now() + (attempts + 1) * interval '5 minutes' end where id = o.id;
  end;
end;
$$;
revoke execute on function public._dispatch_mail(bigint) from public, anon, authenticated;

create or replace function public._enqueue_mail(p_reservation bigint) returns void
language plpgsql security definer set search_path = public
as $$
declare
  n notify_settings; r record; v_status text; v_err text; v_id bigint; v_payload jsonb; v_subject text;
  s timestamp; e timestamp; v_wd text;
begin
  select * into n from notify_settings where id = 1;
  select res.id, res.start_at, res.end_at, res.name, res.school, res.people, res.contact, res.parking, ro.name as room_name
    into r from reservations res join rooms ro on ro.id = res.room_id where res.id = p_reservation;
  if r.id is null then return; end if;
  s := r.start_at at time zone 'Asia/Tokyo'; e := r.end_at at time zone 'Asia/Tokyo';
  v_wd := (array['日', '月', '火', '水', '木', '金', '土'])[extract(dow from s)::int + 1];
  v_payload := jsonb_build_object(
    'date', to_char(s, 'YYYY-MM-DD'), 'weekday', v_wd, 'start', to_char(s, 'HH24:MI'), 'end', to_char(e, 'HH24:MI'),
    'room', r.room_name, 'people', r.people, 'name', r.name, 'school', r.school, 'contact', r.contact,
    'parking', case when r.parking > 0 then r.parking end,
    'admin_url', n.admin_url || '?date=' || to_char(s, 'YYYY-MM-DD'));
  v_subject := case when n.subject_prefix <> '' then n.subject_prefix || ' ' else '' end
    || '予約が入りました ' || to_char(s, 'MM/DD') || '(' || v_wd || ') ' || to_char(s, 'HH24:MI') || '〜' || to_char(e, 'HH24:MI') || ' ' || r.room_name || ' ' || r.name || '様';
  if not n.enabled then
    v_status := 'disabled';
  elsif (select count(*) from mail_outbox where created_at > now() - interval '1 hour' and status in ('pending', 'sending', 'sent', 'failed', 'test')) >= n.max_per_hour then
    v_status := 'throttled'; v_err := '1時間の上限（' || n.max_per_hour || '通）を超えたため、メールは送りませんでした';
  elsif r.name = '__TEST__' then
    v_status := 'test';
  else
    v_status := 'pending';
  end if;
  insert into mail_outbox (reservation_id, subject, payload, status, error) values (r.id, v_subject, v_payload, v_status, v_err) returning id into v_id;
  if v_status = 'pending' then perform public._dispatch_mail(v_id); end if;
end;
$$;
revoke execute on function public._enqueue_mail(bigint) from public, anon, authenticated;

-- 呼び出しの結果を読む・失敗の再送（1分ごとの定期実行、または管理者の操作）
create or replace function public.mail_outbox_sweep() returns void
language plpgsql security definer set search_path = public
as $$
declare
  o record; resp record;
begin
  if session_user not in ('postgres', 'supabase_admin') and not is_admin() then raise exception '管理者だけが使えます'; end if;
  for o in select * from mail_outbox where status = 'sending' loop
    select status_code, error_msg, left(coalesce(content::text, ''), 200) as content into resp from net._http_response where id = o.request_id;
    if found then
      if resp.status_code between 200 and 299 then
        update mail_outbox set status = 'sent', sent_at = now(), error = null, next_try_at = null where id = o.id;
      else
        update mail_outbox set status = 'failed', error = '送信先の応答：' || coalesce(resp.status_code::text, '—') || ' ' || coalesce(resp.error_msg, resp.content, ''),
               next_try_at = case when o.attempts < 3 then now() + o.attempts * interval '5 minutes' end where id = o.id;
      end if;
    elsif o.created_at < now() - interval '10 minutes' then
      update mail_outbox set status = 'failed', error = '送信先から応答がありませんでした',
             next_try_at = case when o.attempts < 3 then now() + o.attempts * interval '5 minutes' end where id = o.id;
    end if;
  end loop;
  for o in select id from mail_outbox where status = 'failed' and attempts < 3 and next_try_at is not null and next_try_at <= now() loop
    update mail_outbox set status = 'pending' where id = o.id;
    perform public._dispatch_mail(o.id);
  end loop;
  delete from mail_outbox where created_at < now() - interval '90 days';
end;
$$;
revoke execute on function public.mail_outbox_sweep() from public, anon, authenticated;
grant execute on function public.mail_outbox_sweep() to authenticated;

create or replace function public.mail_outbox_retry(p_id bigint) returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  update mail_outbox set status = 'pending', attempts = 0, error = null, next_try_at = null where id = p_id and status in ('failed', 'throttled');
  perform public._dispatch_mail(p_id);
end;
$$;
revoke execute on function public.mail_outbox_retry(bigint) from public, anon, authenticated;
grant execute on function public.mail_outbox_retry(bigint) to authenticated;

-- 設定の確認用：テストメールを1通送る（通知がオフでも送る。宛先・URL・合言葉がそろっているか確かめられる）
create or replace function public.mail_send_test() returns bigint
language plpgsql security definer set search_path = public
as $$
declare n notify_settings; v_id bigint;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  select * into n from notify_settings where id = 1;
  insert into mail_outbox (subject, payload, status) values (
    case when n.subject_prefix <> '' then n.subject_prefix || ' ' else '' end || 'テストメール（予約通知の確認）',
    jsonb_build_object('date', to_char(now() at time zone 'Asia/Tokyo', 'YYYY-MM-DD'), 'weekday', '', 'start', '00:00', 'end', '00:00', 'room', '（テスト）', 'people', 1,
                       'name', 'テスト送信', 'school', null, 'contact', null, 'parking', null, 'admin_url', n.admin_url), 'pending') returning id into v_id;
  perform public._dispatch_mail(v_id);
  return v_id;
end;
$$;
revoke execute on function public.mail_send_test() from public, anon, authenticated;
grant execute on function public.mail_send_test() to authenticated;

-- 1分ごとに結果を読む（pg_cron が使えない環境では、管理画面の「状態を更新」で同じことができる）
do $$
begin
  perform cron.unschedule('mail-outbox-sweep');
exception when others then null;
end $$;
do $$
begin
  perform cron.schedule('mail-outbox-sweep', '* * * * *', 'select public.mail_outbox_sweep()');
exception when others then raise notice 'pg_cron の予約に失敗しました（拡張を有効にしてから、もう一度実行してください）: %', sqlerrm;
end $$;

-- ───────── 6. 一般の予約：先に取れる日数・接続元の上限・メールの記録（021 の create_reservation に足しただけ） ─────────
drop function if exists public.create_reservation(int, timestamptz, timestamptz, text, text, text, int, text);
create or replace function public.create_reservation(
  p_room_id  int,
  p_start_at timestamptz,
  p_end_at   timestamptz,
  p_name     text,
  p_school   text default null,
  p_source   text default null,
  p_people   int  default 1,
  p_contact  text default null
) returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
  s timestamp := p_start_at at time zone 'Asia/Tokyo';
  e timestamp := p_end_at   at time zone 'Asia/Tokyo';
  v_open  time := '10:00';
  v_close time := '21:00';
  v_closed boolean := false;
  v_charge boolean := true;
  v_capacity int;
  v_buf interval;
  v_days int; v_ih int; v_iday int; v_hash text;
begin
  p_name   := btrim(coalesce(p_name, ''));
  p_school := nullif(btrim(coalesce(p_school, '')), '');
  p_source := nullif(btrim(coalesce(p_source, '')), '');
  p_people := coalesce(p_people, 1);
  p_contact := nullif(btrim(coalesce(p_contact, '')), '');
  if char_length(p_contact) > 100 then
    raise exception '連絡先は100文字以内で入力してください';
  end if;

  if not exists (select 1 from rooms where id = p_room_id and is_public) then
    raise exception 'この部屋は予約できません';
  end if;
  if p_name = '' then
    raise exception '名前を入力してください';
  end if;
  select capacity into v_capacity from rooms where id = p_room_id;
  if p_people < 1 or p_people > 200 then
    raise exception '人数を確認してください';
  end if;
  if v_capacity is not null and p_people > v_capacity then
    raise exception 'この部屋の定員は %人です', v_capacity;
  end if;
  if p_start_at is null or p_end_at is null or p_end_at <= p_start_at then
    raise exception '開始と終了の時刻を確認してください';
  end if;
  if extract(second from s) <> 0 or extract(minute from s)::int % 15 <> 0
     or extract(second from e) <> 0 or extract(minute from e)::int % 15 <> 0 then
    raise exception '時刻は15分単位で指定してください';
  end if;
  if p_end_at - p_start_at < interval '30 minutes' then
    raise exception '予約は30分以上でお願いします';
  end if;
  if p_end_at - p_start_at > interval '3 hours' then
    raise exception '1回の予約は3時間までです';
  end if;

  select open_time, close_time, is_closed into v_open, v_close, v_closed
    from business_hours where weekday = extract(dow from s)::int;
  if v_closed then
    raise exception 'この日は定休日です';
  end if;
  if s < s::date + coalesce(v_open, '10:00') or e > s::date + coalesce(v_close, '21:00') then
    raise exception '予約できる時間は %〜% です', to_char(coalesce(v_open, '10:00'), 'FMHH24:MI'), to_char(coalesce(v_close, '21:00'), 'FMHH24:MI');
  end if;
  if exists (select 1 from closures c
              where (c.room_id is null or c.room_id = p_room_id)
                and tstzrange(c.start_at, c.end_at, '[)') && tstzrange(p_start_at, p_end_at, '[)')) then
    raise exception 'その時間は予約を受け付けていません';
  end if;
  -- 定期レッスンの前後の余白（設定 lesson_buffer_min）にかかる時間は、一般の予約を受け付けない。
  -- レッスンそのものと重なる場合は、今までどおり排他制約が重複エラー(23P01)にする（ここでは余白だけを見る）
  select make_interval(mins => ss.lesson_buffer_min) into v_buf from shop_settings ss where ss.id = 1;
  v_buf := coalesce(v_buf, interval '30 minutes');
  if v_buf > interval '0' and exists (
       select 1 from reservations r
        where r.room_id = p_room_id and r.lesson_id is not null and r.deleted_at is null
          and r.status not in ('cancelled', 'released')
          and tstzrange(r.start_at - v_buf, r.end_at + v_buf, '[)') && tstzrange(p_start_at, p_end_at, '[)')
          and not (tstzrange(r.start_at, r.end_at, '[)') && tstzrange(p_start_at, p_end_at, '[)'))) then
    raise exception 'その時間は準備のため予約できません。前後の時間をお選びください';
  end if;
  if p_start_at <= now() then
    raise exception '過ぎた時間は予約できません';
  end if;

  -- いたずら対策：先に取れる日数と、同じ接続元からの件数（設定は shop_settings。管理者が変えられる）
  select max_days_ahead, ip_limit_hour, ip_limit_day into v_days, v_ih, v_iday from shop_settings where id = 1;
  v_days := coalesce(v_days, 60); v_ih := coalesce(v_ih, 10); v_iday := coalesce(v_iday, 20);
  if p_start_at > now() + make_interval(days => v_days) then
    raise exception '予約できるのは今日から%日先までです', v_days;
  end if;
  if public._client_ip() is not null then
    v_hash := md5('jujido:' || public._client_ip());
    delete from booking_attempts where at < now() - interval '2 days';
    if (select count(*) from booking_attempts where ip_hash = v_hash and at > now() - interval '1 hour') >= v_ih then
      raise exception '短時間に予約が集中しています。しばらく時間をおいてから、もう一度お試しください';
    end if;
    if (select count(*) from booking_attempts where ip_hash = v_hash and at > now() - interval '1 day') >= v_iday then
      raise exception '本日の予約の上限に達しました。明日以降にお試しいただくか、お店にご連絡ください';
    end if;
  end if;

  select public_charge into v_charge from price_settings where id = 1;
  if coalesce(v_charge, true) then
    insert into reservations (room_id, start_at, end_at, name, school, source, people, contact)
    values (p_room_id, p_start_at, p_end_at, p_name, p_school, p_source, p_people, p_contact)
    returning id into v_id;
  else
    insert into reservations (room_id, start_at, end_at, name, school, source, people, contact, payment, price_override)
    values (p_room_id, p_start_at, p_end_at, p_name, p_school, p_source, p_people, p_contact, 'free', 0)
    returning id into v_id;
  end if;
  if v_hash is not null then insert into booking_attempts (ip_hash) values (v_hash); end if;
  -- 管理者へのメール通知の記録（失敗しても予約は必ず成功させる）
  begin
    perform public._enqueue_mail(v_id);
  exception when others then
    null;
  end;
  return v_id;
end;
$$;
revoke execute on function public.create_reservation(int, timestamptz, timestamptz, text, text, text, int, text) from public, anon, authenticated;
grant execute on function public.create_reservation(int, timestamptz, timestamptz, text, text, text, int, text) to anon, authenticated;

-- ───────── 7. テストの後片付け（メールの記録と、この接続元の件数も消す） ─────────
drop function if exists public.delete_test_data();
create or replace function public.delete_test_data()
returns table (n_reservations int, n_closures int, n_rooms int, n_hall_extras int, n_lessons int, n_teachers int, n_bills int, n_visits int, n_absences int, n_photos int, n_mail int)
language plpgsql security definer set search_path = public
as $$
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;

  -- 消す対象の「テストの定期レッスン」：名前が __TEST__ で2099年以降に始まるもの、または __TEST__ の教室にあるもの
  create temp table _t_lessons on commit drop as
    select l.id from lessons l
     where (l.student_name = '__TEST__' and l.starts_on >= '2099-01-01')
        or l.room_id in (select r.id from rooms r where r.name = '__TEST__');
  create temp table _t_rooms on commit drop as select r.id from rooms r where r.name = '__TEST__';

  delete from room_photos where path like '\_\_TEST\_\_/%' or room_id in (select id from _t_rooms);
  get diagnostics n_photos = row_count;

  delete from lesson_bills
   where (student_name = '__TEST__' and month >= '2099-01-01') or lesson_id in (select id from _t_lessons);
  get diagnostics n_bills = row_count;

  delete from visits where name = '__TEST__' and visit_at >= '2099-01-01';
  get diagnostics n_visits = row_count;
  delete from absences where staff_name = '__TEST__' and start_at >= '2099-01-01';
  get diagnostics n_absences = row_count;

  -- 予約：テストの名前（2099年以降）、テストの定期レッスンの仮押さえ、__TEST__ の教室の中の予約
  delete from reservations
   where (name = '__TEST__' and start_at >= '2099-01-01')
      or lesson_id in (select id from _t_lessons)
      or room_id in (select id from _t_rooms);
  get diagnostics n_reservations = row_count;

  delete from closures
   where (reason = '__TEST__' and start_at >= '2099-01-01') or room_id in (select id from _t_rooms);
  get diagnostics n_closures = row_count;

  -- 定期レッスン：ほかの予約・請求がぶら下がっていれば、その1件だけ残す（失敗させない）
  delete from lessons l where l.id in (select id from _t_lessons)
    and not exists (select 1 from reservations x where x.lesson_id = l.id)
    and not exists (select 1 from lesson_bills y where y.lesson_id = l.id);
  get diagnostics n_lessons = row_count;

  -- 教室は最後。ほかのデータが残っている教室は消さない（失敗させない）
  delete from rooms r where r.id in (select id from _t_rooms)
    and not exists (select 1 from reservations x where x.room_id = r.id)
    and not exists (select 1 from lessons y where y.room_id = r.id)
    and not exists (select 1 from closures z where z.room_id = r.id);
  get diagnostics n_rooms = row_count;

  delete from mail_outbox where payload->>'name' = '__TEST__' or reservation_id in (select id from reservations where name = '__TEST__' and start_at >= '2099-01-01');
  get diagnostics n_mail = row_count;
  if public._client_ip() is not null then delete from booking_attempts where ip_hash = md5('jujido:' || public._client_ip()); end if;
  delete from hall_extras where name like '\_\_TEST\_\_%';
  get diagnostics n_hall_extras = row_count;
  delete from teachers where name like '\_\_TEST\_\_%';
  get diagnostics n_teachers = row_count;
  return next;
end;
$$;
revoke execute on function public.delete_test_data() from public, anon, authenticated;
grant execute on function public.delete_test_data() to authenticated;
