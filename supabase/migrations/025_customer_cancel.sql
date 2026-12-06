-- 025: お客さんが自分で予約を取り消せる仕組み（取り消しコード）と、お客さん向けの確認メール（任意）
-- Supabase の SQL Editor に貼って Run。既存の予約・教室・料金・写真・変更履歴・メールの記録は消えません。何度実行しても同じ結果になります。
--
-- ■ 取り消しコード
--   ・一般の予約（create_reservation_v2）が入るとき、予約ごとに、推測できない長い使い捨てのコード（uuid 2つ分の乱数＝約244ビット・16進64文字）を作る。
--     DB にはコードそのものは保存せず、sha256 のハッシュだけを reservations.cancel_token_hash に保存する（一般の人にも管理者にも読めない列。変更履歴にも出さない）
--   ・コードの実物は、予約が入った直後の応答で、1回だけ返す。予約の確認メール（お客さん向け）に載せる分だけは、送るまでの間、mail_outbox.secret（管理者にも読めない列）に置き、送ったら消す
--   ・取り消せるのは「一般の予約画面から入った・状態が確定の予約」だけ。定期レッスンの回・管理画面から入れた予約・実施済み・キャンセル済みは対象外
--   ・取り消せる期限：shop_settings.cancel_deadline_min（既定 120＝利用開始の2時間前まで。0＝利用開始までいつでも。-1＝取り消し不可）
--   ・コードが合わない・期限切れ・対象外は、理由を区別せず、同じ「見つかりません」（public_reservation_by_token は0行、public_cancel_by_token は false）
--   ・接続元ごとの「失敗」の回数に上限（shop_settings.cancel_try_hour。既定 1時間10回）。コードは推測できないので、通常の使い方では失敗しない
--   ・取り消すと、予約は「キャンセル」（cancelled_by = 'customer'）になり、枠は空きに戻る。変更履歴にも「お客さんが取り消し」と残る。お店には取り消しのメールの記録ができる
-- ■ お客さん向けの確認メール（任意）
--   ・予約フォームの「メールアドレス（任意）」→ reservations.email（100文字まで・管理者だけが読める）
--   ・notify_settings.customer_mail_enabled が true のときだけ送る（既定 false。DNS の確認が終わるまでオフ）。オフのときは、記録に「送らず」と残す
--   ・独立した上限：1時間あたりの総数（customer_mail_per_hour。既定20）・接続元ごと（1時間5通）・宛先ごと（1日3通）。1つの予約につき確認メールは1通だけ
-- ■ 作り変える関数：create_reservation（戻り値は今までどおり bigint。中身は create_reservation_v2 を呼ぶ）、_enqueue_mail、_dispatch_mail、write_audit、delete_test_data

-- ───────── 1. 列と設定 ─────────
alter table reservations add column if not exists cancel_token_hash text;
alter table reservations add column if not exists email text;
alter table reservations add column if not exists cancelled_by text;   -- キャンセルした人：customer（お客さん）／null（管理者など）
do $$ begin
  alter table reservations add constraint reservations_email_len check (email is null or char_length(email) <= 100);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table reservations add constraint reservations_cancelled_by_check check (cancelled_by is null or cancelled_by in ('customer', 'admin'));
exception when duplicate_object then null; end $$;
create unique index if not exists reservations_cancel_token_hash_idx on reservations (cancel_token_hash) where cancel_token_hash is not null;

-- reservations は、列ごとに読める権限にする：ハッシュの列（cancel_token_hash）だけは、管理者にも読ませない（今までの列は、そのまま読める）
revoke select on reservations from authenticated;
grant select (id, room_id, date, start_hour, name, school, source, created_at, group_id, start_at, end_at, status, cancelled_at, category, teacher, course, people,
              contact, staff, note, payment, extras, discount, price_override, deleted_at, price_base, price_extras, price_net, price_tax, price_total,
              series_id, lesson_id, parking, moved_from, moved_from_room, email, cancelled_by) on reservations to authenticated;
-- 今後 reservations に列を足したときは、読ませたい列を、ここと同じように grant select (列) で足すこと

alter table shop_settings add column if not exists cancel_deadline_min int not null default 120 check (cancel_deadline_min between -1 and 60000000);   -- 画面の入力は 43200 分（30日）まで。大きな値は、権限テストが「期限を過ぎた」状態を作るため
alter table shop_settings add column if not exists cancel_try_hour int not null default 10 check (cancel_try_hour between 1 and 100000);
grant update (cancel_deadline_min, cancel_try_hour) on shop_settings to authenticated;

alter table notify_settings add column if not exists customer_mail_enabled boolean not null default false;
alter table notify_settings add column if not exists customer_mail_per_hour int not null default 20 check (customer_mail_per_hour between 1 and 1000);
alter table notify_settings add column if not exists site_url text not null default 'https://jujido-practice-room.vercel.app' check (site_url ~ '^https://[^\s/]+$');
grant update (customer_mail_enabled, customer_mail_per_hour, site_url) on notify_settings to authenticated;

-- 取り消しコードの失敗の回数（接続元ごと。IP そのものは持たず、ハッシュだけ。2日で消える）。誰にも読ませない
create table if not exists cancel_attempts (
  id      bigserial primary key,
  ip_hash text not null,
  at      timestamptz not null default now()
);
create index if not exists cancel_attempts_idx on cancel_attempts (ip_hash, at);
alter table cancel_attempts enable row level security;
revoke all on cancel_attempts from anon, authenticated;

-- メールの記録：お客さん向け・取り消しの種類、宛先、秘密の欄（取り消しリンク。管理者にも読めない）
alter table mail_outbox add column if not exists kind text not null default 'admin_new';
alter table mail_outbox add column if not exists to_email text;
alter table mail_outbox add column if not exists ip_hash text;
alter table mail_outbox add column if not exists secret jsonb;
do $$ begin
  alter table mail_outbox add constraint mail_outbox_kind_check check (kind in ('admin_new', 'admin_cancel', 'customer_confirm'));
exception when duplicate_object then null; end $$;
create unique index if not exists mail_outbox_one_confirm on mail_outbox (reservation_id) where kind = 'customer_confirm';
revoke select on mail_outbox from authenticated;
grant select (id, reservation_id, subject, payload, status, attempts, error, request_id, next_try_at, created_at, sent_at, kind, to_email) on mail_outbox to authenticated;

-- ───────── 2. 変更履歴に、取り消しコードのハッシュを残さない ─────────
create or replace function public.write_audit() returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'cancel_token_hash' end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'cancel_token_hash' end;
  b jsonb; a jsonb;
  k text;
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_role text := coalesce(claims->>'role', '');
begin
  if tg_op = 'UPDATE' then
    b := '{}'; a := '{}';
    for k in select jsonb_object_keys(n) loop
      if k <> 'updated_at' and (o->k) is distinct from (n->k) then
        b := b || jsonb_build_object(k, o->k);
        a := a || jsonb_build_object(k, n->k);
      end if;
    end loop;
    if a = '{}' then return new; end if;   -- 何も変わっていない
  else
    b := o; a := n;
  end if;
  insert into audit_log (actor, actor_email, actor_kind, table_name, row_id, action, before, after)
  values (
    nullif(claims->>'sub', '')::uuid,
    claims->>'email',
    case when v_role = 'authenticated' then 'admin' when v_role = 'anon' then 'public' else 'system' end,
    tg_table_name,
    coalesce(n->>'id', o->>'id', n->>'weekday', o->>'weekday'),
    lower(tg_op), b, a);
  return coalesce(new, old);
end;
$$;
revoke execute on function public.write_audit() from public, anon, authenticated;

-- ───────── 3. メールの記録をつくる・送る（お客さん向け・取り消しの種類に対応） ─────────
create or replace function public._dispatch_mail(p_id bigint) returns void
language plpgsql security definer set search_path = public
as $$
declare
  n notify_settings; o mail_outbox; v_secret text; v_req bigint; v_to text;
begin
  select * into o from mail_outbox where id = p_id for update;
  if o.id is null or o.status <> 'pending' then return; end if;
  select * into n from notify_settings where id = 1;
  v_to := coalesce(o.to_email, n.to_email);
  if v_to is null or n.function_url is null then
    update mail_outbox set status = 'failed', error = '送り先（宛先・Edge Function の URL）が設定されていません', next_try_at = null, attempts = attempts + 1, secret = null where id = o.id;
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
      body := jsonb_build_object('id', o.id, 'kind', o.kind, 'to', v_to, 'from', n.from_email, 'subject', o.subject, 'payload', o.payload, 'secret', o.secret),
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

drop function if exists public._enqueue_mail(bigint);
create or replace function public._enqueue_mail(p_reservation bigint, p_kind text default 'admin_new', p_secret jsonb default null, p_ip_hash text default null) returns void
language plpgsql security definer set search_path = public
as $$
declare
  n notify_settings; r record; v_status text; v_err text; v_id bigint; v_payload jsonb; v_subject text; v_to text;
  s timestamp; e timestamp; v_wd text; v_when text;
begin
  select * into n from notify_settings where id = 1;
  select res.id, res.start_at, res.end_at, res.name, res.school, res.people, res.contact, res.parking, res.email, ro.name as room_name
    into r from reservations res join rooms ro on ro.id = res.room_id where res.id = p_reservation;
  if r.id is null then return; end if;
  s := r.start_at at time zone 'Asia/Tokyo'; e := r.end_at at time zone 'Asia/Tokyo';
  v_wd := (array['日', '月', '火', '水', '木', '金', '土'])[extract(dow from s)::int + 1];
  v_when := to_char(s, 'MM/DD') || '(' || v_wd || ') ' || to_char(s, 'HH24:MI') || '〜' || to_char(e, 'HH24:MI') || ' ' || r.room_name;
  v_payload := jsonb_build_object(
    'date', to_char(s, 'YYYY-MM-DD'), 'weekday', v_wd, 'start', to_char(s, 'HH24:MI'), 'end', to_char(e, 'HH24:MI'),
    'room', r.room_name, 'people', r.people, 'name', r.name, 'school', r.school, 'contact', r.contact,
    'parking', case when r.parking > 0 then r.parking end,
    'admin_url', n.admin_url || '?date=' || to_char(s, 'YYYY-MM-DD'));

  if p_kind = 'customer_confirm' then
    -- お客さん向けの確認メール：スイッチがオンのときだけ。上限は管理者向けとは別（総数・接続元ごと・宛先ごと）。1つの予約につき1通
    v_to := lower(btrim(coalesce(r.email, '')));
    if v_to = '' then return; end if;
    v_subject := '【十字堂楽器店】ご予約を受け付けました ' || v_when;
    v_payload := v_payload - 'contact' - 'parking' - 'admin_url' || jsonb_build_object('customer', true);
    if not n.customer_mail_enabled then
      v_status := 'disabled'; p_secret := null;
    elsif (select count(*) from mail_outbox where kind = 'customer_confirm' and created_at > now() - interval '1 hour'
             and (status in ('pending', 'sending', 'sent', 'failed') or (status = 'test' and n.customer_mail_per_hour <= 2))) >= n.customer_mail_per_hour then
      v_status := 'throttled'; v_err := 'お客さん向けメールの1時間の上限（' || n.customer_mail_per_hour || '通）を超えたため、送りませんでした'; p_secret := null;
    elsif p_ip_hash is not null and (select count(*) from mail_outbox where kind = 'customer_confirm' and ip_hash = p_ip_hash and created_at > now() - interval '1 hour'
             and status in ('pending', 'sending', 'sent', 'failed', 'test')) >= 5 then
      v_status := 'throttled'; v_err := '同じ接続元からのお客さん向けメールが、1時間に5通を超えたため、送りませんでした'; p_secret := null;
    elsif (select count(*) from mail_outbox where kind = 'customer_confirm' and to_email = v_to and created_at > now() - interval '1 day'
             and status in ('pending', 'sending', 'sent', 'failed', 'test')) >= 3 then
      v_status := 'throttled'; v_err := '同じ宛先へのお客さん向けメールが、1日に3通を超えたため、送りませんでした'; p_secret := null;
    elsif r.name = '__TEST__' then
      v_status := 'test'; p_secret := null;
    else
      v_status := 'pending';
    end if;
    insert into mail_outbox (reservation_id, kind, to_email, ip_hash, subject, payload, secret, status, error)
    values (r.id, 'customer_confirm', v_to, p_ip_hash, v_subject, v_payload, p_secret, v_status, v_err)
    on conflict (reservation_id) where kind = 'customer_confirm' do nothing
    returning id into v_id;
    if v_id is not null and v_status = 'pending' then perform public._dispatch_mail(v_id); end if;
    return;
  end if;

  -- お店向け（予約が入った／お客さんが取り消した）
  v_subject := case when n.subject_prefix <> '' then n.subject_prefix || ' ' else '' end
    || case when p_kind = 'admin_cancel' then '予約が取り消されました ' else '予約が入りました ' end
    || v_when || ' ' || r.name || '様';
  if p_kind = 'admin_cancel' then v_payload := v_payload || jsonb_build_object('cancelled', true); end if;
  if not n.enabled then
    v_status := 'disabled';
  elsif (select count(*) from mail_outbox where kind <> 'customer_confirm' and created_at > now() - interval '1 hour'
           and (status in ('pending', 'sending', 'sent', 'failed') or (status = 'test' and n.max_per_hour <= 2))) >= n.max_per_hour then
    v_status := 'throttled'; v_err := '1時間の上限（' || n.max_per_hour || '通）を超えたため、メールは送りませんでした';
  elsif r.name = '__TEST__' then
    v_status := 'test';
  else
    v_status := 'pending';
  end if;
  insert into mail_outbox (reservation_id, kind, subject, payload, status, error) values (r.id, p_kind, v_subject, v_payload, v_status, v_err) returning id into v_id;
  if v_status = 'pending' then perform public._dispatch_mail(v_id); end if;
end;
$$;
revoke execute on function public._enqueue_mail(bigint, text, jsonb, text) from public, anon, authenticated;

-- 結果を読む：送り終わった記録の秘密（取り消しリンク）は、その場で消す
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
        update mail_outbox set status = 'sent', sent_at = now(), error = null, next_try_at = null, secret = null where id = o.id;
      else
        update mail_outbox set status = 'failed', error = '送信先の応答：' || coalesce(resp.status_code::text, '—') || ' ' || coalesce(resp.error_msg, resp.content, ''),
               next_try_at = case when o.attempts < 3 then now() + o.attempts * interval '5 minutes' end,
               secret = case when o.attempts < 3 then secret end where id = o.id;
      end if;
    elsif o.created_at < now() - interval '10 minutes' then
      update mail_outbox set status = 'failed', error = '送信先から応答がありませんでした',
             next_try_at = case when o.attempts < 3 then now() + o.attempts * interval '5 minutes' end,
             secret = case when o.attempts < 3 then secret end where id = o.id;
    end if;
  end loop;
  for o in select id from mail_outbox where status = 'failed' and attempts < 3 and next_try_at is not null and next_try_at <= now() loop
    update mail_outbox set status = 'pending' where id = o.id;
    perform public._dispatch_mail(o.id);
  end loop;
  update mail_outbox set secret = null where secret is not null and created_at < now() - interval '3 days';   -- 取り消しリンクを、いつまでも残さない
  delete from mail_outbox where created_at < now() - interval '90 days';
end;
$$;
revoke execute on function public.mail_outbox_sweep() from public, anon, authenticated;
grant execute on function public.mail_outbox_sweep() to authenticated;

-- ───────── 4. 取り消し（一般の人が呼べる。コードのハッシュで探す） ─────────
-- 接続元ごとの失敗の回数。上限に達していたら、理由（しばらく時間をおく）を返す
create or replace function public._cancel_gate() returns void
language plpgsql security definer set search_path = public
as $$
declare v_hash text; v_lim int;
begin
  if public._client_ip() is null then return; end if;
  v_hash := md5('jujido:' || public._client_ip());
  select cancel_try_hour into v_lim from shop_settings where id = 1;
  delete from cancel_attempts where at < now() - interval '2 days';
  if (select count(*) from cancel_attempts where ip_hash = v_hash and at > now() - interval '1 hour') >= coalesce(v_lim, 10) then
    raise exception '短時間に何度も確認されました。しばらく時間をおいてから、もう一度お試しください';
  end if;
end;
$$;
revoke execute on function public._cancel_gate() from public, anon, authenticated;

create or replace function public._cancel_fail() returns void
language plpgsql security definer set search_path = public
as $$
begin
  if public._client_ip() is not null then insert into cancel_attempts (ip_hash) values (md5('jujido:' || public._client_ip())); end if;
end;
$$;
revoke execute on function public._cancel_fail() from public, anon, authenticated;

-- 取り消せる予約を探す（なければ id が null）。for_update = true なら行をロックする
create or replace function public._find_cancellable(p_token text, p_lock boolean) returns reservations
language plpgsql security definer set search_path = public
as $$
declare r reservations; v_min int;
begin
  if p_token is null or char_length(p_token) < 20 or char_length(p_token) > 200 then return null; end if;
  select cancel_deadline_min into v_min from shop_settings where id = 1;
  v_min := coalesce(v_min, 120);
  if v_min = -1 then return null; end if;
  if p_lock then
    select * into r from reservations where cancel_token_hash = encode(sha256(convert_to(p_token, 'utf8')), 'hex') for update;
  else
    select * into r from reservations where cancel_token_hash = encode(sha256(convert_to(p_token, 'utf8')), 'hex');
  end if;
  if r.id is null then return null; end if;
  -- 対象は、一般の予約画面から入った・確定の予約だけ（定期レッスンの回・管理画面から入れた予約・実施済み・キャンセル済み・削除済みは対象外）
  if r.status <> 'confirmed' or r.deleted_at is not null or r.lesson_id is not null or r.source = 'admin' then return null; end if;
  -- 期限：利用開始の v_min 分前まで（0 なら、利用開始まで）
  if now() >= r.start_at - make_interval(mins => v_min) then return null; end if;
  return r;
end;
$$;
revoke execute on function public._find_cancellable(text, boolean) from public, anon, authenticated;

-- 取り消しの確認：取り消せるときだけ1行（部屋・日時・人数・期限）。合わない・期限切れ・対象外は、同じ「0行」
create or replace function public.public_reservation_by_token(p_token text)
returns table (room_name text, start_at timestamptz, end_at timestamptz, people int, deadline timestamptz)
language plpgsql security definer set search_path = public
as $$
declare r reservations; v_min int;
begin
  perform public._cancel_gate();
  r := public._find_cancellable(p_token, false);
  if r.id is null then perform public._cancel_fail(); return; end if;
  select cancel_deadline_min into v_min from shop_settings where id = 1;
  room_name := (select ro.name from rooms ro where ro.id = r.room_id);
  start_at := r.start_at; end_at := r.end_at; people := r.people;
  deadline := r.start_at - make_interval(mins => greatest(0, coalesce(v_min, 120)));
  return next;
end;
$$;
revoke execute on function public.public_reservation_by_token(text) from public;
grant execute on function public.public_reservation_by_token(text) to anon, authenticated;

-- 取り消す：成功は true。合わない・期限切れ・対象外・すでに取り消し済みは、同じ false
create or replace function public.public_cancel_by_token(p_token text) returns boolean
language plpgsql security definer set search_path = public
as $$
declare r reservations;
begin
  perform public._cancel_gate();
  r := public._find_cancellable(p_token, true);
  if r.id is null then perform public._cancel_fail(); return false; end if;
  update reservations set status = 'cancelled', cancelled_by = 'customer' where id = r.id;
  begin
    perform public._enqueue_mail(r.id, 'admin_cancel');   -- お店への通知（失敗しても、取り消しは必ず成功させる）
  exception when others then null;
  end;
  return true;
end;
$$;
revoke execute on function public.public_cancel_by_token(text) from public;
grant execute on function public.public_cancel_by_token(text) to anon, authenticated;

-- 予約画面が使う、公開してよい設定だけ（お客さん向けメールのスイッチ・取り消しができるか）
create or replace function public.public_config() returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'customer_mail', coalesce((select customer_mail_enabled from notify_settings where id = 1), false),
    'cancel_enabled', coalesce((select cancel_deadline_min from shop_settings where id = 1), 120) <> -1)
$$;
revoke execute on function public.public_config() from public;
grant execute on function public.public_config() to anon, authenticated;

-- ───────── 5. 一般の予約：取り消しコードつき（create_reservation_v2）と、今までの create_reservation ─────────
create or replace function public.create_reservation_v2(
  p_room_id  int,
  p_start_at timestamptz,
  p_end_at   timestamptz,
  p_name     text,
  p_school   text default null,
  p_source   text default null,
  p_people   int  default 1,
  p_contact  text default null,
  p_email    text default null
) returns table (new_id bigint, cancel_code text, cancel_allowed boolean, cancel_deadline timestamptz)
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
  v_email text; v_code text; v_min int; v_site text;
begin
  p_name   := btrim(coalesce(p_name, ''));
  p_school := nullif(btrim(coalesce(p_school, '')), '');
  p_source := nullif(btrim(coalesce(p_source, '')), '');
  p_people := coalesce(p_people, 1);
  p_contact := nullif(btrim(coalesce(p_contact, '')), '');
  if char_length(p_contact) > 100 then
    raise exception '連絡先は100文字以内で入力してください';
  end if;
  v_email := nullif(lower(btrim(coalesce(p_email, ''))), '');
  if v_email is not null and (char_length(v_email) > 100 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    raise exception 'メールアドレスを確認してください';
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

  -- 取り消しコード：乱数（uuid を2つ＝約244ビット）。DB にはハッシュだけを保存し、コードの実物は、この応答で1回だけ返す。取り消し不可の設定（-1）のときは作らない
  select cancel_deadline_min into v_min from shop_settings where id = 1;
  v_min := coalesce(v_min, 120);
  if v_min <> -1 then v_code := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''); end if;

  select public_charge into v_charge from price_settings where id = 1;
  if coalesce(v_charge, true) then
    insert into reservations (room_id, start_at, end_at, name, school, source, people, contact, email, cancel_token_hash)
    values (p_room_id, p_start_at, p_end_at, p_name, p_school, p_source, p_people, p_contact, v_email,
            case when v_code is not null then encode(sha256(convert_to(v_code, 'utf8')), 'hex') end)
    returning id into v_id;
  else
    insert into reservations (room_id, start_at, end_at, name, school, source, people, contact, email, cancel_token_hash, payment, price_override)
    values (p_room_id, p_start_at, p_end_at, p_name, p_school, p_source, p_people, p_contact, v_email,
            case when v_code is not null then encode(sha256(convert_to(v_code, 'utf8')), 'hex') end, 'free', 0)
    returning id into v_id;
  end if;
  if v_hash is not null then insert into booking_attempts (ip_hash) values (v_hash); end if;
  -- メールの記録：お店向け（予約が入った）と、メールアドレスがあればお客さん向けの確認メール。失敗しても予約は必ず成功させる
  begin
    perform public._enqueue_mail(v_id);
  exception when others then
    null;
  end;
  if v_email is not null then
    begin
      select site_url into v_site from notify_settings where id = 1;
      perform public._enqueue_mail(v_id, 'customer_confirm',
        case when v_code is not null then jsonb_build_object('cancel_url', coalesce(v_site, 'https://jujido-practice-room.vercel.app') || '/cancel#' || v_code,
               'deadline', to_char((p_start_at - make_interval(mins => greatest(0, v_min))) at time zone 'Asia/Tokyo', 'MM/DD HH24:MI')) end,
        v_hash);
    exception when others then
      null;
    end;
  end if;
  new_id := v_id;
  cancel_code := v_code;
  cancel_allowed := v_code is not null;
  cancel_deadline := case when v_code is not null then p_start_at - make_interval(mins => greatest(0, v_min)) end;
  return next;
end;
$$;
revoke execute on function public.create_reservation_v2(int, timestamptz, timestamptz, text, text, text, int, text, text) from public, anon, authenticated;
grant execute on function public.create_reservation_v2(int, timestamptz, timestamptz, text, text, text, int, text, text) to anon, authenticated;

-- 今までの create_reservation（戻り値は bigint のまま。既存の呼び出し・テストを壊さない）。中身は create_reservation_v2
create or replace function public.create_reservation(
  p_room_id int, p_start_at timestamptz, p_end_at timestamptz, p_name text,
  p_school text default null, p_source text default null, p_people int default 1, p_contact text default null
) returns bigint
language plpgsql security definer set search_path = public
as $$
begin
  return (select v.new_id from public.create_reservation_v2(p_room_id, p_start_at, p_end_at, p_name, p_school, p_source, p_people, p_contact, null) v);
end;
$$;
revoke execute on function public.create_reservation(int, timestamptz, timestamptz, text, text, text, int, text) from public, anon, authenticated;
grant execute on function public.create_reservation(int, timestamptz, timestamptz, text, text, text, int, text) to anon, authenticated;

-- ───────── 6. テストの後片付け（取り消しの失敗の回数も消す） ─────────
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
  if public._client_ip() is not null then delete from cancel_attempts where ip_hash = md5('jujido:' || public._client_ip()); end if;
  delete from hall_extras where name like '\_\_TEST\_\_%';
  get diagnostics n_hall_extras = row_count;
  delete from teachers where name like '\_\_TEST\_\_%';
  get diagnostics n_teachers = row_count;
  return next;
end;
$$;
revoke execute on function public.delete_test_data() from public, anon, authenticated;
grant execute on function public.delete_test_data() to authenticated;
