-- 012: 定期レッスン（フェーズ①）講師マスタ・定期レッスン・1年分の仮押さえ・駐車場の上限
-- Supabase の SQL Editor に貼って Run。既存の予約・教室・料金・変更履歴は消えません。何度実行しても同じ結果になります。
--
-- ・定期レッスン（lessons）：生徒・講師・コース単位で1件。曜日・時間・部屋・プラン・月謝・会場費・駐車場台数
-- ・登録すると1年分の該当日が「仮予約」（仮押さえ）になる。仮押さえも重なり判定に入る（既存の排他制約のまま）
-- ・一般の予約画面では仮押さえも「予約済」としか見えない
-- ・駐車場：前後の余白（既定30分）を含めて重なる定期レッスンの台数の合計が上限（既定9台）を超える保存は DB が拒否する
-- ・既存の定期予約（series_id）は lessons に移行する（予約の行は消さずに lesson_id でつなぐ）

-- ───────── 1. 講師マスタ ─────────
create table if not exists teachers (
  id         bigserial primary key,
  name       text not null unique check (char_length(name) between 1 and 40),
  active     boolean not null default true,     -- false なら新しい登録では選べない（過去の予約の名前は残る）
  sort_order int not null default 0
);
alter table teachers enable row level security;
revoke all on teachers from anon, authenticated;
grant select, insert, update, delete on teachers to authenticated;
grant usage on sequence teachers_id_seq to authenticated;
drop policy if exists "admins manage teachers" on teachers;
create policy "admins manage teachers" on teachers for all to authenticated using (is_admin()) with check (is_admin());

-- 既存の予約に入っている講師名を取り込む
insert into teachers (name, sort_order)
select t, (row_number() over (order by t))::int
  from (select distinct btrim(teacher) as t from reservations
         where teacher is not null and btrim(teacher) <> '' and char_length(btrim(teacher)) <= 40) x
on conflict (name) do nothing;

-- ───────── 2. 設定（前後の余白・駐車場） ─────────
alter table shop_settings add column if not exists lesson_buffer_min int not null default 30
  check (lesson_buffer_min between 0 and 180 and lesson_buffer_min % 15 = 0);       -- 定期レッスンの前後の余白（分）
alter table shop_settings add column if not exists parking_limit int not null default 9
  check (parking_limit between 0 and 50);                                           -- 駐車場の上限（台）
alter table shop_settings add column if not exists parking_notice_threshold int not null default 4
  check (parking_notice_threshold between 0 and 50);                                -- 一般画面で「利用できません」に切り替える台数
grant update (analysis_open, analysis_close, lesson_buffer_min, parking_limit, parking_notice_threshold) on shop_settings to authenticated;

-- ───────── 3. 定期レッスン ─────────
create table if not exists lessons (
  id               bigserial primary key,
  student_name     text not null check (char_length(btrim(student_name)) between 1 and 50),
  school           text check (char_length(school) <= 50),
  teacher          text check (char_length(teacher) <= 40),
  course           text check (char_length(course) <= 40),
  contact          text check (char_length(contact) <= 60),
  note             text check (char_length(note) <= 500),
  room_id          int  not null references rooms(id),
  weekday          smallint not null check (weekday between 0 and 6),   -- 0=日〜6=土
  start_time       time not null,
  end_time         time not null,
  plan_count       smallint check (plan_count in (2, 3, 4)),            -- 月2回・3回・4回（移行した定期は未設定）
  monthly_fee      int check (monthly_fee >= 0),                        -- 月謝（円）
  venue_rate       numeric(5, 2) check (venue_rate between 0 and 100),  -- 会場費（月謝に対する%）
  venue_fee        int check (venue_fee >= 0),                          -- 会場費（円）。講師が店に払う
  parking          int not null default 0 check (parking between 0 and 20),
  starts_on        date not null,
  ends_on          date,                                                -- 空なら継続中
  hold_until       date,                                                -- 仮押さえを作った最後の日
  auto_extend      boolean not null default true,                       -- 仮押さえを1年先まで自動で延ばす
  legacy_series_id uuid unique,                                         -- 移行元の series_id
  created_at       timestamptz not null default now(),
  check (end_time > start_time),
  check (extract(minute from start_time)::int % 15 = 0 and extract(minute from end_time)::int % 15 = 0),
  check (ends_on is null or ends_on >= starts_on),
  check (venue_fee is null or monthly_fee is null or venue_fee <= monthly_fee)
);
alter table lessons enable row level security;
revoke all on lessons from anon, authenticated;
grant select on lessons to authenticated;                               -- 書き込みは下の関数（管理者のみ）から
drop policy if exists "admins read lessons" on lessons;
create policy "admins read lessons" on lessons for select to authenticated using (is_admin());

alter table reservations add column if not exists lesson_id bigint references lessons(id);
alter table reservations add column if not exists parking int not null default 0 check (parking between 0 and 20);
create index if not exists reservations_lesson_id_idx on reservations (lesson_id) where lesson_id is not null;

-- ───────── 4. 駐車場の上限 ─────────
-- 定期レッスンの前後の余白を含めて重なる台数の合計の「いちばん多い瞬間」を返す（自分の分 p_add を含む）
create or replace function public._parking_total(p_start timestamptz, p_end timestamptz, p_add int, p_exclude bigint)
returns int language plpgsql stable security definer set search_path = public
as $$
declare
  buf interval;
  r int;
begin
  select make_interval(mins => lesson_buffer_min) into buf from shop_settings where id = 1;
  buf := coalesce(buf, interval '30 minutes');
  with own as (select p_start - buf as s, p_end + buf as e),
  others as (
    select o.start_at - buf as s, o.end_at + buf as e, o.parking as n
      from reservations o, own
     where o.parking > 0 and o.lesson_id is not null and o.id <> coalesce(p_exclude, -1)
       and o.status not in ('cancelled', 'released') and o.deleted_at is null
       and o.start_at - buf < own.e and o.end_at + buf > own.s
  ),
  pts as (select own.s as t from own union select others.s from others, own where others.s > own.s)
  select max(p_add + coalesce((select sum(others.n) from others where others.s <= pts.t and pts.t < others.e), 0)) into r from pts;
  return coalesce(r, p_add);
end;
$$;
revoke execute on function public._parking_total(timestamptz, timestamptz, int, bigint) from public, anon, authenticated;

create or replace function public.check_parking() returns trigger
language plpgsql security definer set search_path = public
as $$
declare lim int; total int;
begin
  if new.parking > 0 and new.lesson_id is not null and new.status not in ('cancelled', 'released') and new.deleted_at is null then
    perform pg_advisory_xact_lock(7001);                 -- 同時に登録されても取りこぼさない
    select parking_limit into lim from shop_settings where id = 1;
    lim := coalesce(lim, 9);
    total := public._parking_total(new.start_at, new.end_at, new.parking, new.id);
    if total > lim then
      raise exception '駐車場の上限（%台）を超えます', lim using errcode = 'PK001';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.check_parking() from public, anon, authenticated;
drop trigger if exists reservations_parking on reservations;
create trigger reservations_parking before insert or update on reservations
  for each row execute function public.check_parking();

-- ───────── 5. 仮押さえを作る（内部用。管理者向けの関数からだけ呼ぶ） ─────────
-- p_from 以降で最初の p_weekday から、毎週 p_to まで。定休日・予約不可枠・ほかの予約と重なる日・駐車場が上限を超える日は作らず、理由を返す
create or replace function public._place_lesson_holds(
  p_lesson_id bigint, p_room_id int, p_weekday int, p_start time, p_end time, p_parking int,
  p_from date, p_to date, p_fields jsonb, p_dry boolean
) returns table (day date, ok boolean, reason text, id bigint)
language plpgsql security definer set search_path = public
as $$
declare
  d date;
  s timestamptz; e timestamptz;
  v_closed boolean;
  v_reason text;
  v_id bigint;
  v_lim int;
begin
  -- この関数の戻り値にも id 列があるため、表の列は必ず別名で修飾する（修飾しないと 42702 "id is ambiguous"）
  select ss.parking_limit into v_lim from shop_settings ss where ss.id = 1;
  v_lim := coalesce(v_lim, 9);
  d := p_from + ((p_weekday - extract(dow from p_from)::int + 7) % 7);
  while d <= p_to loop
    s := (d + p_start) at time zone 'Asia/Tokyo';
    e := (d + p_end)   at time zone 'Asia/Tokyo';
    v_reason := null; v_id := null;

    select bh.is_closed into v_closed from business_hours bh where bh.weekday = extract(dow from d)::int;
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
    if v_reason is null and p_parking > 0 and public._parking_total(s, e, p_parking, null) > v_lim then
      v_reason := '駐車場が上限（' || v_lim || '台）を超えます';
    end if;

    if v_reason is null and not p_dry then
      begin
        insert into reservations (room_id, start_at, end_at, source, lesson_id, parking, name, school, status, category,
                                  teacher, course, people, contact, note, payment)
        values (p_room_id, s, e, 'admin', p_lesson_id, p_parking, p_fields->>'name', nullif(p_fields->>'school', ''),
                'tentative', 'lesson', nullif(p_fields->>'teacher', ''), nullif(p_fields->>'course', ''), 1,
                nullif(p_fields->>'contact', ''), nullif(p_fields->>'note', ''), 'free')
        returning reservations.id into v_id;
      exception
        when exclusion_violation then v_reason := '重複';
        when sqlstate 'PK001' then v_reason := '駐車場が上限（' || v_lim || '台）を超えます';
      end;
    end if;

    day := d; ok := v_reason is null; reason := v_reason; id := v_id;
    return next;
    d := d + 7;
  end loop;
end;
$$;
revoke execute on function public._place_lesson_holds(bigint, int, int, time, time, int, date, date, jsonb, boolean) from public, anon, authenticated;

-- ───────── 6. 定期レッスンの登録（管理者のみ）：確認（dry run）と登録 ─────────
-- p_fields: student_name, school, teacher, course, contact, note, room_id, weekday, start_time('HH:MM'), end_time,
--           plan_count, monthly_fee, venue_rate, venue_fee, parking, starts_on, ends_on
-- 会場費は「%」か「金額」の片方があればもう片方を自動計算する（両方あればそのまま）
create or replace function public.create_lesson(p_fields jsonb, p_dry_run boolean default true, p_horizon_days int default 365)
returns table (day date, ok boolean, reason text, id bigint)
language plpgsql security definer set search_path = public
as $$
declare
  v_id bigint;
  v_fee int := nullif(p_fields->>'monthly_fee', '')::int;
  v_rate numeric := nullif(p_fields->>'venue_rate', '')::numeric;
  v_vfee int := nullif(p_fields->>'venue_fee', '')::int;
  v_starts date := (p_fields->>'starts_on')::date;
  v_ends date := nullif(p_fields->>'ends_on', '')::date;
  v_from date;
  v_to date;
  v_room int := (p_fields->>'room_id')::int;
  v_wd int := (p_fields->>'weekday')::int;
  v_st time := (p_fields->>'start_time')::time;
  v_en time := (p_fields->>'end_time')::time;
  v_pk int := coalesce(nullif(p_fields->>'parking', '')::int, 0);
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  if v_fee is not null then
    if v_vfee is null and v_rate is not null then v_vfee := round(v_fee * v_rate / 100.0); end if;
    if v_rate is null and v_vfee is not null and v_fee > 0 then v_rate := round(v_vfee * 100.0 / v_fee, 2); end if;
  end if;
  v_from := greatest(v_starts, (now() at time zone 'Asia/Tokyo')::date);
  v_to := least(coalesce(v_ends, v_from + p_horizon_days), v_from + p_horizon_days);

  -- 駐車場が上限を超える日が1日でもあれば、登録そのものを拒否する（確認だけのときは理由つきで返す）
  if not p_dry_run and exists (select 1 from public._place_lesson_holds(null, v_room, v_wd, v_st, v_en, v_pk, v_from, v_to, '{}'::jsonb, true) x
                                where x.reason like '駐車場%') then
    raise exception '駐車場の上限を超える日があるため登録できません' using errcode = 'PK001';
  end if;

  -- 入力の検証（表の制約に任せる）。確認だけのときは作ったものを取り消す
  begin
    insert into lessons (student_name, school, teacher, course, contact, note, room_id, weekday, start_time, end_time,
                         plan_count, monthly_fee, venue_rate, venue_fee, parking, starts_on, ends_on, hold_until)
    values (btrim(p_fields->>'student_name'), nullif(p_fields->>'school', ''), nullif(p_fields->>'teacher', ''),
            nullif(p_fields->>'course', ''), nullif(p_fields->>'contact', ''), nullif(p_fields->>'note', ''),
            v_room, v_wd, v_st, v_en, nullif(p_fields->>'plan_count', '')::smallint, v_fee, v_rate, v_vfee, v_pk, v_starts, v_ends, v_to)
    returning lessons.id into v_id;
    if p_dry_run then raise exception 'dry run' using errcode = 'PKDRY'; end if;
  exception when sqlstate 'PKDRY' then
    v_id := null;
  end;

  return query select * from public._place_lesson_holds(
    v_id, v_room, v_wd, v_st, v_en, v_pk, v_from, v_to,
    jsonb_build_object('name', btrim(p_fields->>'student_name'), 'school', p_fields->>'school', 'teacher', p_fields->>'teacher',
                       'course', p_fields->>'course', 'contact', p_fields->>'contact', 'note', p_fields->>'note'),
    p_dry_run);
end;
$$;
revoke execute on function public.create_lesson(jsonb, boolean, int) from public, anon;
grant execute on function public.create_lesson(jsonb, boolean, int) to authenticated;

-- ───────── 7. 定期レッスンの編集（曜日・時間・部屋以外）：これからの予約にも反映 ─────────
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
   where lesson_id = p_id and deleted_at is null and status in ('tentative', 'confirmed')
     and start_at >= (date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo');
end;
$$;
revoke execute on function public.update_lesson(bigint, jsonb) from public, anon;
grant execute on function public.update_lesson(bigint, jsonb) to authenticated;

-- ───────── 8. 定期レッスンの終了：p_from 以降の予約を削除（論理削除）し、延長を止める ─────────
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
   where lesson_id = p_id and deleted_at is null and status in ('tentative', 'confirmed')
     and start_at >= (p_from::timestamp at time zone 'Asia/Tokyo');
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.end_lesson(bigint, date) from public, anon;
grant execute on function public.end_lesson(bigint, date) to authenticated;

-- ───────── 9. 仮押さえの延長：常に1年先まで（管理画面を開いたときに呼ぶ。作れなかった日だけ返す。p_lesson で1件だけも可） ─────────
create or replace function public.extend_lesson_holds(p_lesson bigint default null)
returns table (lesson bigint, day date, ok boolean, reason text)
language plpgsql security definer set search_path = public
as $$
declare
  l lessons;
  v_today date := (now() at time zone 'Asia/Tokyo')::date;
  v_from date;
  v_to date;
  x record;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  for l in select * from lessons where (p_lesson is null or id = p_lesson) and auto_extend
                      and (ends_on is null or hold_until is null or hold_until < ends_on) order by id loop
    v_to := least(coalesce(l.ends_on, greatest(l.starts_on, v_today) + 365), greatest(l.starts_on, v_today) + 365);
    v_from := case when l.hold_until is null then greatest(l.starts_on, v_today) else greatest(l.hold_until + 1, v_today) end;
    if v_from <= v_to then
      for x in select * from public._place_lesson_holds(l.id, l.room_id, l.weekday, l.start_time, l.end_time, l.parking, v_from, v_to,
                 jsonb_build_object('name', l.student_name, 'school', l.school, 'teacher', l.teacher, 'course', l.course,
                                    'contact', l.contact, 'note', l.note), false) loop
        if not x.ok then lesson := l.id; day := x.day; ok := false; reason := x.reason; return next; end if;
      end loop;
      update lessons set hold_until = v_to where id = l.id;
    end if;
  end loop;
end;
$$;
revoke execute on function public.extend_lesson_holds(bigint) from public, anon;
grant execute on function public.extend_lesson_holds(bigint) to authenticated;

-- ───────── 10. 既存の定期予約（series_id）を定期レッスンへ移行 ─────────
-- まとまりごとに1件作る（曜日・時間・部屋・名前などは最初の回から）。プラン・月謝は未設定（画面で入力）。
-- 仮押さえの自動延長はオフ（今の見た目を変えない。画面で「自動で延ばす」をオンにできる）。予約の行は消さずにつなぐ
insert into lessons (student_name, school, teacher, course, contact, note, room_id, weekday, start_time, end_time,
                     parking, starts_on, hold_until, auto_extend, legacy_series_id)
select f.name, f.school, f.teacher, f.course, f.contact, f.note, f.room_id,
       extract(dow from f.start_at at time zone 'Asia/Tokyo')::int,
       (f.start_at at time zone 'Asia/Tokyo')::time, (f.end_at at time zone 'Asia/Tokyo')::time,
       0, g.first_day, g.last_day, false, f.series_id
  from (select distinct on (series_id) * from reservations
         where series_id is not null and deleted_at is null and name <> '__TEST__'
           and (end_at at time zone 'Asia/Tokyo')::date = (start_at at time zone 'Asia/Tokyo')::date
         order by series_id, start_at) f
  join (select series_id, min((start_at at time zone 'Asia/Tokyo')::date) as first_day, max((start_at at time zone 'Asia/Tokyo')::date) as last_day
          from reservations where series_id is not null and deleted_at is null group by series_id) g using (series_id)
 where not exists (select 1 from lessons l where l.legacy_series_id = f.series_id);

update reservations r set lesson_id = l.id
  from lessons l
 where l.legacy_series_id = r.series_id and r.lesson_id is null;

-- ───────── 11. テストデータ削除の関数を広げる（定期レッスン・講師） ─────────
drop function if exists public.delete_test_data();
create or replace function public.delete_test_data()
returns table (n_reservations int, n_closures int, n_rooms int, n_hall_extras int, n_lessons int, n_teachers int)
language plpgsql security definer set search_path = public
as $$
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  delete from reservations where name = '__TEST__' and start_at >= '2099-01-01';
  get diagnostics n_reservations = row_count;
  delete from closures where reason = '__TEST__' and start_at >= '2099-01-01';
  get diagnostics n_closures = row_count;
  delete from lessons l where l.student_name = '__TEST__' and l.starts_on >= '2099-01-01'
    and not exists (select 1 from reservations x where x.lesson_id = l.id);
  get diagnostics n_lessons = row_count;
  delete from rooms r where r.name = '__TEST__' and not exists (select 1 from reservations x where x.room_id = r.id)
    and not exists (select 1 from lessons y where y.room_id = r.id);
  get diagnostics n_rooms = row_count;
  delete from hall_extras where name like '\_\_TEST\_\_%';
  get diagnostics n_hall_extras = row_count;
  delete from teachers where name like '\_\_TEST\_\_%';
  get diagnostics n_teachers = row_count;
  return next;
end;
$$;
revoke execute on function public.delete_test_data() from public, anon, authenticated;
grant execute on function public.delete_test_data() to authenticated;

-- ───────── 12. 変更履歴に定期レッスン・講師を加える ─────────
do $$
declare t text;
begin
  foreach t in array array['lessons', 'teachers'] loop
    execute format('drop trigger if exists %I on %I', t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on %I for each row execute function public.write_audit()', t || '_audit', t);
  end loop;
end $$;
