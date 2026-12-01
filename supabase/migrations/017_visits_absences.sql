-- 017: 一般来店の行（フェーズ⑤）来店予定と不在
-- Supabase の SQL Editor に貼って Run。既存の予約・教室・料金・変更履歴は消えません。何度実行しても同じ結果になります。
--
-- ・visits   ：店頭に来るお客さん（相談・試奏など）の来店予定。部屋は使わない。時間の幅ではなく「15:00頃」の点で持つ
-- ・absences ：担当者の不在（「扇 不在 13:00〜15:00」）。修理・相談の担当者がいない時間がひと目でわかるように
-- ・どちらも管理者だけが読み書きできる。一般の予約画面には行も中身も一切出さない（anon には何も付与しない）
-- ・来店予定の車は、駐車場の上限（parking_limit）の判定には入れない（管理画面に目安として出すだけ）
-- ・削除は deleted_at を入れる（行は残す）。変更は履歴（audit_log）に記録する

-- ───────── 1. 来店予定 ─────────
create table if not exists visits (
  id           bigserial primary key,
  visit_at     timestamptz not null
                 check (extract(second from (visit_at at time zone 'Asia/Tokyo')) = 0 and extract(minute from (visit_at at time zone 'Asia/Tokyo'))::int % 15 = 0),
  name         text not null check (char_length(btrim(name)) between 1 and 50),
  contact      text check (char_length(contact) <= 60),
  purpose      text not null default 'other' check (purpose in ('repair', 'browse', 'trial', 'other')),   -- 修理の相談／楽器を見たい／試奏したい／その他
  cars         int not null default 0 check (cars between 0 and 20),                                      -- お車の台数（0＝なし）
  stay_minutes int check (stay_minutes between 15 and 720 and stay_minutes % 15 = 0),                     -- おおよその在店時間（任意）
  note         text check (char_length(note) <= 500),
  staff        text check (char_length(staff) <= 40),                                                      -- 受付担当
  created_at   timestamptz not null default now(),
  deleted_at   timestamptz
);
create index if not exists visits_visit_at_idx on visits (visit_at) where deleted_at is null;
alter table visits enable row level security;
revoke all on visits from anon, authenticated;
grant select on visits to authenticated;
grant insert (visit_at, name, contact, purpose, cars, stay_minutes, note, staff) on visits to authenticated;
grant update (visit_at, name, contact, purpose, cars, stay_minutes, note, staff, deleted_at) on visits to authenticated;
grant usage on sequence visits_id_seq to authenticated;
drop policy if exists "admins manage visits" on visits;
create policy "admins manage visits" on visits for all to authenticated using (is_admin()) with check (is_admin());

-- ───────── 2. 不在 ─────────
create table if not exists absences (
  id         bigserial primary key,
  staff_name text not null check (char_length(btrim(staff_name)) between 1 and 40),
  start_at   timestamptz not null
               check (extract(second from (start_at at time zone 'Asia/Tokyo')) = 0 and extract(minute from (start_at at time zone 'Asia/Tokyo'))::int % 15 = 0),
  end_at     timestamptz not null
               check (extract(second from (end_at at time zone 'Asia/Tokyo')) = 0 and extract(minute from (end_at at time zone 'Asia/Tokyo'))::int % 15 = 0),
  reason     text check (char_length(reason) <= 40),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (end_at > start_at)
);
create index if not exists absences_start_at_idx on absences (start_at) where deleted_at is null;
alter table absences enable row level security;
revoke all on absences from anon, authenticated;
grant select on absences to authenticated;
grant insert (staff_name, start_at, end_at, reason) on absences to authenticated;
grant update (staff_name, start_at, end_at, reason, deleted_at) on absences to authenticated;
grant usage on sequence absences_id_seq to authenticated;
drop policy if exists "admins manage absences" on absences;
create policy "admins manage absences" on absences for all to authenticated using (is_admin()) with check (is_admin());

-- 削除日時は DB が今の時刻で記録する（画面から好きな日時は入れられない）
create or replace function public.set_deleted_at() returns trigger
language plpgsql set search_path = public
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then new.deleted_at := now();
  elsif new.deleted_at is not null then new.deleted_at := old.deleted_at;
  end if;
  return new;
end;
$$;
revoke execute on function public.set_deleted_at() from public, anon, authenticated;
drop trigger if exists visits_deleted_at on visits;
create trigger visits_deleted_at before update on visits for each row execute function public.set_deleted_at();
drop trigger if exists absences_deleted_at on absences;
create trigger absences_deleted_at before update on absences for each row execute function public.set_deleted_at();

-- ───────── 3. テストデータ削除の関数に来店予定・不在を加える ─────────
drop function if exists public.delete_test_data();
create or replace function public.delete_test_data()
returns table (n_reservations int, n_closures int, n_rooms int, n_hall_extras int, n_lessons int, n_teachers int, n_bills int, n_visits int, n_absences int)
language plpgsql security definer set search_path = public
as $$
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  delete from lesson_bills where student_name = '__TEST__' and month >= '2099-01-01';
  get diagnostics n_bills = row_count;
  delete from visits where name = '__TEST__' and visit_at >= '2099-01-01';
  get diagnostics n_visits = row_count;
  delete from absences where staff_name = '__TEST__' and start_at >= '2099-01-01';
  get diagnostics n_absences = row_count;
  delete from reservations where name = '__TEST__' and start_at >= '2099-01-01';
  get diagnostics n_reservations = row_count;
  delete from closures where reason = '__TEST__' and start_at >= '2099-01-01';
  get diagnostics n_closures = row_count;
  delete from lessons l where l.student_name = '__TEST__' and l.starts_on >= '2099-01-01'
    and not exists (select 1 from reservations x where x.lesson_id = l.id)
    and not exists (select 1 from lesson_bills y where y.lesson_id = l.id);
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

-- ───────── 4. 変更履歴に来店予定・不在を加える ─────────
do $$
declare t text;
begin
  foreach t in array array['visits', 'absences'] loop
    execute format('drop trigger if exists %I on %I', t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on %I for each row execute function public.write_audit()', t || '_audit', t);
  end loop;
end $$;
