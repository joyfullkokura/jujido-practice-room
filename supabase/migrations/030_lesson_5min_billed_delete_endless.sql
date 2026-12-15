-- 030: 定期レッスンの時刻を5分単位に／請求のある月の回も削除できる（入金済みの月だけ残す）／編集で「無期限」「終了日」を変えられる
-- Supabase の SQL Editor に貼って Run。既存の予約・定期レッスン・請求・履歴は変わりません。何度実行しても同じ結果になります。
--
-- ■ 1. 時刻の単位（定期レッスンだけ5分単位）
--   ・予約の時刻：15分単位の制約（reservations_quarter_hour）を、「定期レッスンの回（lesson_id がある）だけ5分単位でもよい」形に置き換える。
--     一般の予約・管理者の一般貸出・単発のレッスンなどは、今までどおり15分単位だけ（DB が拒否する）
--   ・定期レッスン本体（lessons）の開始・終了時刻も5分単位に
--   ・臨時変更（move_lesson_session）の時刻も、5分単位まで（定期レッスンの回だけが対象の関数）
--   ・一般のお客さんの予約（create_reservation など）は、15分単位のまま（変えない）
-- ■ 2. 回の削除（delete_lesson_sessions）：会場費の請求がある月の回も、削除できる
--   ・請求（lesson_bills）は、定期レッスン×月で持っていて、回を指す外部キーはない。回を消しても請求は壊れない
--   ・入金済み（paid）の請求がある月の回だけは、削除せずに残す（件数と月を返す）
--   ・未収（unpaid）の請求がある月の回は、削除できる。そのときの月を unpaid_months で返す（画面が「請求は作成済みです。売上 → 会場費で直してください」と知らせる）。請求は自動では変えない
-- ■ 3. 定期レッスンの編集（update_lesson）：終了日（ends_on）も渡せる
--   ・p_fields に ends_on があれば、終了日を変える。空（null）は無期限（自動の延長をオンにして、常に1年先まで予定が入る）
--   ・終了日を決めたとき、その翌日以降の予定・確定の回は削除し（論理削除）、自動の延長を止める（end_lesson と同じ）
--   ・終了日が今と同じなら、何もしない（保存のたびに回が消えることはない）。p_fields に ends_on がなければ、今までどおり終了日には触らない

-- ───────── 1. 時刻の単位 ─────────
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.reservations'::regclass and conname = 'reservations_time_step') then
    alter table public.reservations add constraint reservations_time_step check (
      extract(second from start_at) = 0 and extract(second from end_at) = 0
      and ((extract(minute from start_at)::int % 15 = 0 and extract(minute from end_at)::int % 15 = 0)
           or (lesson_id is not null and extract(minute from start_at)::int % 5 = 0 and extract(minute from end_at)::int % 5 = 0)));
  end if;
  alter table public.reservations drop constraint if exists reservations_quarter_hour;   -- 古い制約（全部の予約が15分単位）

  if not exists (select 1 from pg_constraint where conrelid = 'public.lessons'::regclass and conname = 'lessons_time_step5') then
    alter table public.lessons add constraint lessons_time_step5
      check (extract(minute from start_time)::int % 5 = 0 and extract(minute from end_time)::int % 5 = 0);
  end if;
  -- 古い制約（開始・終了が15分単位）を外す（名前が自動でついているので、中身で探す）
  declare c record;
  begin
    for c in select conname from pg_constraint
              where conrelid = 'public.lessons'::regclass and contype = 'c' and conname <> 'lessons_time_step5'
                and pg_get_constraintdef(oid) like '%start_time%' and pg_get_constraintdef(oid) like '%15%' and pg_get_constraintdef(oid) like '%minute%' loop
      execute format('alter table public.lessons drop constraint %I', c.conname);
    end loop;
  end;
end $$;

create or replace function public.move_lesson_session(p_reservation bigint, p_start timestamptz, p_end timestamptz, p_room int)
returns void
language plpgsql security definer set search_path = public
as $$
declare r reservations;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  select * into r from reservations where id = p_reservation and deleted_at is null;
  if not found or r.lesson_id is null then raise exception '定期レッスンの回ではありません'; end if;
  if r.status not in ('tentative', 'confirmed', 'released') then raise exception 'この回は臨時変更できません（利用済み・キャンセル済み）'; end if;
  if p_end <= p_start then raise exception '開始と終了の時刻を確認してください'; end if;
  if extract(second from (p_start at time zone 'Asia/Tokyo')) <> 0 or extract(minute from (p_start at time zone 'Asia/Tokyo'))::int % 5 <> 0
     or extract(second from (p_end at time zone 'Asia/Tokyo')) <> 0 or extract(minute from (p_end at time zone 'Asia/Tokyo'))::int % 5 <> 0 then
    raise exception '時刻は5分単位で指定してください';
  end if;
  if not exists (select 1 from rooms where id = p_room) then raise exception '部屋が見つかりません'; end if;
  if p_start = r.start_at and p_end = r.end_at and p_room = r.room_id then raise exception '変更がありません'; end if;
  perform pg_advisory_xact_lock(7001);
  update reservations set
    moved_from = coalesce(moved_from, r.start_at), moved_from_room = coalesce(moved_from_room, r.room_id),
    start_at = p_start, end_at = p_end, room_id = p_room, status = 'confirmed'
   where id = p_reservation;
end;
$$;
revoke execute on function public.move_lesson_session(bigint, timestamptz, timestamptz, int) from public, anon;
grant execute on function public.move_lesson_session(bigint, timestamptz, timestamptz, int) to authenticated;

-- ───────── 2. 回の削除：入金済みの請求がある月の回だけ残す ─────────
drop function if exists public.delete_lesson_sessions(bigint, text, boolean, boolean);
create or replace function public.delete_lesson_sessions(p_reservation bigint, p_scope text, p_include_past boolean default false, p_dry_run boolean default true)
returns table (n_delete int, n_keep int, n_past_free int, first_day date, last_day date, keep_months text, unpaid_months text)
language plpgsql security definer set search_path = public
as $$
declare
  v_today timestamptz := (date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo');
  v_today_d date := (now() at time zone 'Asia/Tokyo')::date;
  t record;
  x record;
  ids bigint[] := '{}';
  months text[] := '{}';
  umonths text[] := '{}';
  v_orig date;
  v_end date;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  select r.* into t from reservations r where r.id = p_reservation and r.deleted_at is null;
  if not found or t.lesson_id is null then raise exception '定期レッスンの回ではありません' using errcode = 'P0001'; end if;
  n_delete := 0; n_keep := 0; n_past_free := 0; first_day := null; last_day := null; keep_months := ''; unpaid_months := '';
  for x in
    select s.*, (date_trunc('month', s.start_at at time zone 'Asia/Tokyo'))::date as mon,
           coalesce((select max(b.status) from lesson_bills b where b.lesson_id = s.lesson_id and b.month = (date_trunc('month', s.start_at at time zone 'Asia/Tokyo'))::date), '') as bill   -- '' ＝請求なし、'paid' ＝入金済み、'unpaid' ＝未収
      from public._lesson_scope_rows(p_reservation, p_scope) s order by s.start_at loop
    -- 「すべて」の過去の回は、チェック（p_include_past）を入れたときだけ消す。入れないときは、対象にしない（残る件数にも数えない）
    if x.start_at < v_today and p_scope = 'all' and not p_include_past then
      if x.bill <> 'paid' then n_past_free := n_past_free + 1; end if;
      continue;
    end if;
    if x.bill = 'paid' then      -- 入金済みの請求がある月の回は、残す
      n_keep := n_keep + 1;
      if not (to_char(x.mon, 'YYYY-MM') = any(months)) then months := months || to_char(x.mon, 'YYYY-MM'); end if;
      continue;
    end if;
    if x.bill = 'unpaid' and not (to_char(x.mon, 'YYYY-MM') = any(umonths)) then umonths := umonths || to_char(x.mon, 'YYYY-MM'); end if;   -- 未収の請求がある月：消せるが、画面が知らせる
    if x.start_at < v_today and p_scope = 'all' then n_past_free := n_past_free + 1; end if;   -- 消す過去の回（チェックあり）
    n_delete := n_delete + 1;
    ids := ids || x.id;
    first_day := coalesce(first_day, (x.start_at at time zone 'Asia/Tokyo')::date);
    last_day := (x.start_at at time zone 'Asia/Tokyo')::date;
  end loop;
  keep_months := array_to_string(months, ',');
  unpaid_months := array_to_string(umonths, ',');
  if not p_dry_run then
    update reservations set deleted_at = now() where id = any(ids);
    if p_scope = 'from' then
      v_orig := (coalesce(t.moved_from, t.start_at) at time zone 'Asia/Tokyo')::date;
      v_end := v_orig - 1;
    elsif p_scope = 'all' then
      v_end := v_today_d - 1;
    end if;
    if v_end is not null then
      update lessons set auto_extend = false, ends_on = greatest(starts_on, least(coalesce(ends_on, v_end), v_end)) where id = t.lesson_id;
    end if;
  end if;
  return next;
end;
$$;
revoke execute on function public.delete_lesson_sessions(bigint, text, boolean, boolean) from public, anon;
grant execute on function public.delete_lesson_sessions(bigint, text, boolean, boolean) to authenticated;

-- ───────── 3. 定期レッスンの編集：終了日・無期限も変えられる ─────────
create or replace function public.update_lesson(p_id bigint, p_fields jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_fee int := nullif(p_fields->>'monthly_fee', '')::int;
  v_rate numeric := nullif(p_fields->>'venue_rate', '')::numeric;
  v_vfee int := nullif(p_fields->>'venue_fee', '')::int;
  v_has_end boolean := p_fields ? 'ends_on';
  v_end date := nullif(p_fields->>'ends_on', '')::date;
  v_old date;
  l lessons;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  select ends_on into v_old from lessons where id = p_id;
  if v_fee is not null then
    if v_vfee is null and v_rate is not null then v_vfee := round(v_fee * v_rate / 100.0); end if;
    if v_rate is null and v_vfee is not null and v_fee > 0 then v_rate := round(v_vfee * 100.0 / v_fee, 2); end if;
  end if;
  update lessons set
    student_name = btrim(p_fields->>'student_name'), school = nullif(p_fields->>'school', ''), teacher = nullif(p_fields->>'teacher', ''),
    course = nullif(p_fields->>'course', ''), contact = nullif(p_fields->>'contact', ''), note = nullif(p_fields->>'note', ''),
    plan_count = nullif(p_fields->>'plan_count', '')::smallint, monthly_fee = v_fee, venue_rate = v_rate, venue_fee = v_vfee,
    parking = coalesce(nullif(p_fields->>'parking', '')::int, 0), auto_extend = coalesce((p_fields->>'auto_extend')::boolean, auto_extend),
    ends_on = case when v_has_end then v_end else ends_on end
   where id = p_id returning * into l;
  if not found then raise exception '定期レッスンが見つかりません'; end if;
  if v_has_end and v_end is distinct from v_old then   -- 終了日が変わったときだけ（同じ値のまま保存しても、回は消えない）
    if v_end is null then
      update lessons set auto_extend = true where id = p_id;            -- 無期限：常に1年先まで自動で予定が入る
    else
      -- 終了日を決める：その翌日以降の予定・確定の回は削除し、自動の延長を止める（end_lesson と同じ）。延長の起点も終了日まで戻す
      update reservations set deleted_at = now()
       where lesson_id = p_id and deleted_at is null and status in ('tentative', 'confirmed')
         and start_at >= ((v_end + 1)::timestamp at time zone 'Asia/Tokyo');
      update lessons set auto_extend = false, hold_until = least(coalesce(hold_until, v_end), v_end) where id = p_id;
    end if;
  end if;
  -- これからの予約（今日以降・仮押さえと確定）に反映
  update reservations set name = l.student_name, school = l.school, teacher = l.teacher, course = l.course,
         contact = l.contact, note = l.note, parking = l.parking
   where lesson_id = p_id and deleted_at is null and status in ('tentative', 'confirmed', 'released')
     and start_at >= (date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo');
end;
$$;
revoke execute on function public.update_lesson(bigint, jsonb) from public, anon;
grant execute on function public.update_lesson(bigint, jsonb) to authenticated;
