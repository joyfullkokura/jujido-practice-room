-- 020: 写真のファイルの場所の制約を確実に入れる／テストデータの後片付け（delete_test_data）を確実にする
-- Supabase の SQL Editor に貼って Run。既存の予約・教室・料金・写真・変更履歴は消えません。何度実行しても同じ結果になります。
--
-- ・019 の再実行では入らなかった room_photos_path_safe（path・thumb_path に「..」と先頭の「/」を使えない）を、
--   「なければ足す」書き方で入れる。すでに入っている環境では何もしない
-- ・delete_test_data：名前・理由が __TEST__ のデータ（2099年以降の予約・定期レッスンとその請求・仮押さえ、__TEST__ の教室の中身）を
--   確実に消す。教室は最後に消し、ほかのデータが残っていても失敗しない（残っていれば、その教室だけ残す）
--   本物のデータ（__TEST__ でない名前・教室）は消さない

-- ───────── 1. 写真の場所の制約（なければ足す） ─────────
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.room_photos'::regclass and conname = 'room_photos_path_safe') then
    alter table public.room_photos add constraint room_photos_path_safe
      check (path !~ '\.\.' and path !~ '^/' and (thumb_path is null or (thumb_path !~ '\.\.' and thumb_path !~ '^/')));
  end if;
end $$;

-- ───────── 2. テストデータの後片付け ─────────
drop function if exists public.delete_test_data();
create or replace function public.delete_test_data()
returns table (n_reservations int, n_closures int, n_rooms int, n_hall_extras int, n_lessons int, n_teachers int, n_bills int, n_visits int, n_absences int, n_photos int)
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

  delete from hall_extras where name like '\_\_TEST\_\_%';
  get diagnostics n_hall_extras = row_count;
  delete from teachers where name like '\_\_TEST\_\_%';
  get diagnostics n_teachers = row_count;
  return next;
end;
$$;
revoke execute on function public.delete_test_data() from public, anon, authenticated;
grant execute on function public.delete_test_data() to authenticated;
