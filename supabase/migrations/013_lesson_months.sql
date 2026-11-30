-- 013: 定期レッスン（フェーズ②）月末の実施日確定・臨時変更・開放
-- Supabase の SQL Editor に貼って Run。既存の予約・教室・料金・変更履歴は消えません。何度実行しても同じ結果になります。
--
-- ・予約状況に「開放（released）」を追加：定期レッスンを行わない日。行は残す（✅を付け直せる）が、重なり判定・一般の空き状況・
--   駐車場の台数・集計から外れる＝一般貸出に開放される。仮押さえ（仮予約）は今までどおり重なり判定に入る
-- ・confirm_lesson_months：月末に実施日の✅を付け外しして確定する（✅＝確定、外した日＝開放）
-- ・move_lesson_session / unmove_lesson_session：特定の1回だけ日時・部屋を臨時変更する（元の枠は空いて開放される）

-- ───────── 1. 予約状況に「開放」を追加。重なり判定はキャンセル・開放を除く ─────────
alter table reservations drop constraint if exists reservations_status_check;
alter table reservations add constraint reservations_status_check
  check (status in ('tentative', 'confirmed', 'used', 'cancelled', 'released'));

-- 新しい制約を先に作ってから古い制約を外す（その間も重複を防ぐ）
do $$ begin
  alter table reservations add constraint reservations_no_overlap_open
    exclude using gist (room_id with =, tstzrange(start_at, end_at, '[)') with &&)
    where (status not in ('cancelled', 'released') and deleted_at is null);
exception when duplicate_object or duplicate_table then null; end $$;
alter table reservations drop constraint if exists reservations_no_overlap_active;

-- 一般の空き状況：開放した日は見えなくなる（一般貸出に開放）
create or replace view booked_slots as
  select room_id, start_at, end_at, (category = 'maint') as is_maint
    from reservations
   where status not in ('cancelled', 'released') and deleted_at is null;
revoke all on booked_slots from anon, authenticated;
grant select on booked_slots to anon, authenticated;

-- 臨時変更の記録（元の日時・部屋）。画面から直接は書けない（下の関数だけ）
alter table reservations add column if not exists moved_from timestamptz;
alter table reservations add column if not exists moved_from_room int references rooms(id);

-- ───────── 2. 「開放」に対応させる既存の関数（繰り返し登録・空き教室検索・定期の編集と終了） ─────────
create or replace function public.create_series(
  p_room_id int, p_first date, p_start_min int, p_end_min int, p_every_days int, p_until date,
  p_fields jsonb, p_dry_run boolean default true
) returns table (day date, ok boolean, reason text, id bigint)
language plpgsql security invoker set search_path = public
as $$
declare
  v_series uuid := gen_random_uuid();
  d date := p_first;
  s timestamptz; e timestamptz;
  v_closed boolean;
  v_reason text;
  v_n int := 0;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  if p_every_days not in (7, 14) then raise exception '繰り返しは毎週か隔週です'; end if;
  if p_until < p_first or p_until > p_first + 366 then raise exception '終了日は開始日から1年以内にしてください'; end if;
  if p_end_min <= p_start_min or p_start_min % 15 <> 0 or p_end_min % 15 <> 0 or p_end_min > 1440 then
    raise exception '開始と終了の時刻を確認してください';
  end if;

  while d <= p_until loop
    v_n := v_n + 1;
    s := (d + make_interval(mins => p_start_min)) at time zone 'Asia/Tokyo';
    e := (d + make_interval(mins => p_end_min))   at time zone 'Asia/Tokyo';
    v_reason := null; id := null;

    select is_closed into v_closed from business_hours where weekday = extract(dow from d)::int;
    if coalesce(v_closed, false) then v_reason := '定休日'; end if;
    if v_reason is null then
      select '予約不可（' || coalesce(c.reason, '休業') || '）' into v_reason from closures c
       where (c.room_id is null or c.room_id = p_room_id)
         and tstzrange(c.start_at, c.end_at, '[)') && tstzrange(s, e, '[)') limit 1;
    end if;
    if v_reason is null then
      select '重複：' || to_char(r.start_at at time zone 'Asia/Tokyo', 'FMHH24:MI') || '〜' || to_char(r.end_at at time zone 'Asia/Tokyo', 'FMHH24:MI') || ' ' || r.name
        into v_reason from reservations r
       where r.room_id = p_room_id and r.status not in ('cancelled', 'released') and r.deleted_at is null
         and tstzrange(r.start_at, r.end_at, '[)') && tstzrange(s, e, '[)') limit 1;
    end if;

    if v_reason is null and not p_dry_run then
      begin
        insert into reservations (room_id, start_at, end_at, source, series_id, name, school, status, category, teacher, course,
                                  people, contact, staff, note, payment, extras, discount, price_override)
        values (p_room_id, s, e, 'admin', v_series,
                btrim(p_fields->>'name'), nullif(btrim(p_fields->>'school'), ''),
                coalesce(p_fields->>'status', 'confirmed'), coalesce(p_fields->>'category', 'lesson'),
                nullif(btrim(p_fields->>'teacher'), ''), nullif(btrim(p_fields->>'course'), ''),
                coalesce((p_fields->>'people')::int, 1), nullif(btrim(p_fields->>'contact'), ''),
                nullif(btrim(p_fields->>'staff'), ''), nullif(btrim(p_fields->>'note'), ''),
                coalesce(p_fields->>'payment', 'free'),
                coalesce(array(select jsonb_array_elements_text(p_fields->'extras')), '{}'),
                coalesce((p_fields->>'discount')::int, 0), (p_fields->>'price_override')::int)
        returning reservations.id into id;
      exception when exclusion_violation then
        v_reason := '重複';
      end;
    end if;

    day := d; ok := v_reason is null; reason := v_reason;
    return next;
    d := d + p_every_days;
  end loop;
end;
$$;
revoke all on function public.create_series(int, date, int, int, int, date, jsonb, boolean) from public;
grant execute on function public.create_series(int, date, int, int, int, date, jsonb, boolean) to authenticated;

create or replace function public.search_free_rooms(
  p_date date, p_start_min int, p_minutes int, p_people int default 1, p_keyword text default ''
) returns table (room_id int, name text, instruments text, capacity int, is_hall boolean, is_public boolean, total int)
language plpgsql stable security invoker set search_path = public
as $$
declare
  s timestamptz := (p_date + make_interval(mins => p_start_min)) at time zone 'Asia/Tokyo';
  e timestamptz := (p_date + make_interval(mins => p_start_min + p_minutes)) at time zone 'Asia/Tokyo';
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  if p_minutes <= 0 or p_start_min % 15 <> 0 or p_minutes % 15 <> 0 or p_start_min + p_minutes > 1440 then
    raise exception '開始と利用時間を確認してください';
  end if;
  return query
    select r.id, r.name, r.instruments, r.capacity, r.is_hall, r.is_public,
           (select q.total from quote_price('rental', r.id, s, e, greatest(1, p_people), '{}', 0, null) q)
      from rooms r
     where (r.capacity is null or r.capacity >= coalesce(p_people, 1))
       and (coalesce(p_keyword, '') = ''
            or (p_keyword = 'ホール' and r.is_hall)
            or (p_keyword <> 'ホール' and coalesce(r.instruments, '') like '%' || p_keyword || '%'))
       and not exists (select 1 from reservations x
                        where x.room_id = r.id and x.status not in ('cancelled', 'released') and x.deleted_at is null
                          and tstzrange(x.start_at, x.end_at, '[)') && tstzrange(s, e, '[)'))
       and not exists (select 1 from closures c
                        where (c.room_id is null or c.room_id = r.id)
                          and tstzrange(c.start_at, c.end_at, '[)') && tstzrange(s, e, '[)'))
     order by r.sort_order, r.id;
end;
$$;
revoke all on function public.search_free_rooms(date, int, int, int, text) from public;
grant execute on function public.search_free_rooms(date, int, int, int, text) to authenticated;

create or replace function public.update_lesson(p_id bigint, p_fields jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_fee int := nullif(p_fields->>'monthly_fee', '')::int;
  v_rate numeric := nullif(p_fields->>'venue_rate', '')::numeric;
  v_vfee int := nullif(p_fields->>'venue_fee', '')::int;
  l lessons;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  if v_fee is not null then
    if v_vfee is null and v_rate is not null then v_vfee := round(v_fee * v_rate / 100.0); end if;
    if v_rate is null and v_vfee is not null and v_fee > 0 then v_rate := round(v_vfee * 100.0 / v_fee, 2); end if;
  end if;
  update lessons set
    student_name = btrim(p_fields->>'student_name'), school = nullif(p_fields->>'school', ''), teacher = nullif(p_fields->>'teacher', ''),
    course = nullif(p_fields->>'course', ''), contact = nullif(p_fields->>'contact', ''), note = nullif(p_fields->>'note', ''),
    plan_count = nullif(p_fields->>'plan_count', '')::smallint, monthly_fee = v_fee, venue_rate = v_rate, venue_fee = v_vfee,
    parking = coalesce(nullif(p_fields->>'parking', '')::int, 0), auto_extend = coalesce((p_fields->>'auto_extend')::boolean, auto_extend)
   where id = p_id returning * into l;
  if not found then raise exception '定期レッスンが見つかりません'; end if;
  -- これからの予約（今日以降・仮押さえと確定）に反映
  update reservations set name = l.student_name, school = l.school, teacher = l.teacher, course = l.course,
         contact = l.contact, note = l.note, parking = l.parking
   where lesson_id = p_id and deleted_at is null and status in ('tentative', 'confirmed', 'released')
     and start_at >= (date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo');
end;
$$;
revoke execute on function public.update_lesson(bigint, jsonb) from public, anon;
grant execute on function public.update_lesson(bigint, jsonb) to authenticated;

create or replace function public.end_lesson(p_id bigint, p_from date)
returns int
language plpgsql security definer set search_path = public
as $$
declare n int;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  update lessons set ends_on = greatest(starts_on, p_from - 1), auto_extend = false where id = p_id;
  if not found then raise exception '定期レッスンが見つかりません'; end if;
  update reservations set deleted_at = now()
   where lesson_id = p_id and deleted_at is null and status in ('tentative', 'confirmed', 'released')
     and start_at >= (p_from::timestamp at time zone 'Asia/Tokyo');
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.end_lesson(bigint, date) from public, anon;
grant execute on function public.end_lesson(bigint, date) to authenticated;

-- ───────── 3. 月末の確定：✅の日は「確定」、外した日は「開放」 ─────────
-- p_month: その月の1日（日本時間）。p_items: [{"lesson": 定期レッスンID, "days": ["2026-12-04", ...]}, ...]（✅の日）
-- 対象は今日以降の「仮予約・確定・開放」の回（臨時変更した回・利用済み・キャンセルには触らない）。
-- 開放していた日を✅に戻すとき、その枠がすでに埋まっていたり駐車場が上限を超えたりする日は、その日だけ失敗として返す（ほかは進める）
create or replace function public.confirm_lesson_months(p_month date, p_items jsonb)
returns table (lesson bigint, confirmed int, released int, failures jsonb)
language plpgsql security definer set search_path = public
as $$
declare
  it jsonb;
  v_lesson bigint;
  v_days date[];
  v_from timestamptz := (p_month::timestamp at time zone 'Asia/Tokyo');
  v_to timestamptz := ((p_month + interval '1 month')::timestamp at time zone 'Asia/Tokyo');
  v_today timestamptz := (date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo');
  r record;
  v_want text;
  v_fail jsonb;
  v_c int; v_r int;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  if extract(day from p_month) <> 1 then raise exception '月の1日を指定してください'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    v_lesson := (it->>'lesson')::bigint;
    v_days := array(select jsonb_array_elements_text(coalesce(it->'days', '[]'::jsonb))::date);
    v_fail := '[]'::jsonb; v_c := 0; v_r := 0;
    if not exists (select 1 from lessons l where l.id = v_lesson) then raise exception '定期レッスンが見つかりません'; end if;
    perform pg_advisory_xact_lock(7001);
    for r in select x.id, x.status, (x.start_at at time zone 'Asia/Tokyo')::date as d from reservations x
              where x.lesson_id = v_lesson and x.deleted_at is null and x.moved_from is null
                and x.status in ('tentative', 'confirmed', 'released')
                and x.start_at >= v_from and x.start_at < v_to and x.start_at >= v_today
              order by x.start_at loop
      v_want := case when r.d = any (v_days) then 'confirmed' else 'released' end;
      if r.status <> v_want then
        begin
          update reservations set status = v_want where id = r.id;
        exception
          when exclusion_violation then v_fail := v_fail || jsonb_build_object('day', r.d, 'reason', 'その時間はほかの予約で埋まっています');
                                        continue;
          when sqlstate 'PK001' then v_fail := v_fail || jsonb_build_object('day', r.d, 'reason', '駐車場が上限を超えます');
                                     continue;
        end;
      end if;
      if v_want = 'confirmed' then v_c := v_c + 1; else v_r := v_r + 1; end if;
    end loop;
    lesson := v_lesson; confirmed := v_c; released := v_r; failures := v_fail;
    return next;
  end loop;
end;
$$;
revoke execute on function public.confirm_lesson_months(date, jsonb) from public, anon;
grant execute on function public.confirm_lesson_months(date, jsonb) to authenticated;

-- ───────── 4. 臨時変更：特定の1回だけ日時・部屋を変える（元の枠は空いて一般貸出に開放される） ─────────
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
  if extract(second from (p_start at time zone 'Asia/Tokyo')) <> 0 or extract(minute from (p_start at time zone 'Asia/Tokyo'))::int % 15 <> 0
     or extract(second from (p_end at time zone 'Asia/Tokyo')) <> 0 or extract(minute from (p_end at time zone 'Asia/Tokyo'))::int % 15 <> 0 then
    raise exception '時刻は15分単位で指定してください';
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

-- 臨時変更を元に戻す（元の日時・部屋。長さは定期レッスンの時間）
create or replace function public.unmove_lesson_session(p_reservation bigint)
returns void
language plpgsql security definer set search_path = public
as $$
declare r reservations; l lessons;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  select * into r from reservations where id = p_reservation and deleted_at is null;
  if not found or r.lesson_id is null or r.moved_from is null then raise exception '臨時変更した回ではありません'; end if;
  select * into l from lessons where id = r.lesson_id;
  perform pg_advisory_xact_lock(7001);
  update reservations set
    start_at = r.moved_from, end_at = r.moved_from + ((l.end_time - l.start_time)::interval),
    room_id = coalesce(r.moved_from_room, r.room_id), moved_from = null, moved_from_room = null, status = 'confirmed'
   where id = p_reservation;
end;
$$;
revoke execute on function public.unmove_lesson_session(bigint) from public, anon;
grant execute on function public.unmove_lesson_session(bigint) to authenticated;
