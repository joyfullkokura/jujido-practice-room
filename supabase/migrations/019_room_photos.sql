-- 019: 教室の写真・入口から2階までの行き方の写真
-- Supabase の SQL Editor に貼って Run。既存の予約・教室・料金・変更履歴は消えません。何度実行しても同じ結果になります。
--
-- ・写真は Storage の公開バケット room-photos に置く（1枚 2MB まで・JPEG/WebP だけ）。一覧は room_photos テーブルで持つ
-- ・一般の人は見るだけ。バケットの一覧取得（list）は管理者だけ。アップロード・更新・削除も管理者だけ（storage.objects の権限）
-- ・room_photos：一般の人は「公開中の教室の写真」と「行き方の写真」だけ読める。書き込みは管理者だけ
-- ・1つの教室につき 8枚まで、行き方は 20枚まで（DB が拒否する）
-- ・変更履歴（audit_log）に記録する。テストの後片付け（delete_test_data）に写真の行を加える

-- ───────── 1. バケット ─────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('room-photos', 'room-photos', true, 2097152, array['image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = 2097152, allowed_mime_types = array['image/jpeg', 'image/webp'];

-- ───────── 2. Storage の権限（管理者だけ。一般の人には何も付けない：見るのは公開 URL） ─────────
drop policy if exists "room photos admin select" on storage.objects;
drop policy if exists "room photos admin insert" on storage.objects;
drop policy if exists "room photos admin update" on storage.objects;
drop policy if exists "room photos admin delete" on storage.objects;
create policy "room photos admin select" on storage.objects for select to authenticated
  using (bucket_id = 'room-photos' and public.is_admin());
create policy "room photos admin insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'room-photos' and public.is_admin());
create policy "room photos admin update" on storage.objects for update to authenticated
  using (bucket_id = 'room-photos' and public.is_admin()) with check (bucket_id = 'room-photos' and public.is_admin());
create policy "room photos admin delete" on storage.objects for delete to authenticated
  using (bucket_id = 'room-photos' and public.is_admin());

-- ───────── 3. 写真の一覧 ─────────
create table if not exists room_photos (
  id         bigserial primary key,
  room_id    int references rooms(id) on delete cascade,
  kind       text not null default 'room' check (kind in ('room', 'guide')),   -- room＝教室の写真／guide＝入口から2階までの行き方
  path       text not null unique check (path ~ '^[A-Za-z0-9_./-]+$' and char_length(path) <= 200),
  thumb_path text check (thumb_path ~ '^[A-Za-z0-9_./-]+$' and char_length(thumb_path) <= 200),
  caption    text check (char_length(caption) <= 100),
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  check ((kind = 'room') = (room_id is not null))
);
-- ファイルの場所に「..」や先頭の「/」は使えない（上の check の文字だけでは「../」が通ってしまうため、あとから足す。何度実行しても同じ）
alter table room_photos drop constraint if exists room_photos_path_safe;
alter table room_photos add constraint room_photos_path_safe
  check (path !~ '\.\.' and path !~ '^/' and (thumb_path is null or (thumb_path !~ '\.\.' and thumb_path !~ '^/')));
create index if not exists room_photos_room_idx on room_photos (room_id, sort_order, id);

alter table room_photos enable row level security;
revoke all on room_photos from anon, authenticated;
grant select on room_photos to anon, authenticated;
grant insert (room_id, kind, path, thumb_path, caption, sort_order) on room_photos to authenticated;
grant update (caption, sort_order) on room_photos to authenticated;
grant delete on room_photos to authenticated;
grant usage on sequence room_photos_id_seq to authenticated;

drop policy if exists "public reads photos" on room_photos;
create policy "public reads photos" on room_photos for select to anon, authenticated
  using (kind = 'guide' or exists (select 1 from rooms r where r.id = room_id and r.is_public));
drop policy if exists "admins manage photos" on room_photos;
create policy "admins manage photos" on room_photos for all to authenticated using (is_admin()) with check (is_admin());

-- 枚数の上限（教室 8枚・行き方 20枚）
create or replace function public.check_photo_limit()
returns trigger language plpgsql security definer set search_path = public
as $$
declare n int;
begin
  perform pg_advisory_xact_lock(7002, coalesce(new.room_id, 0));
  select count(*) into n from room_photos where kind = new.kind and room_id is not distinct from new.room_id;
  if new.kind = 'room' and n >= 8 then
    raise exception '写真は1つの教室につき8枚までです' using errcode = '23514';
  elsif new.kind = 'guide' and n >= 20 then
    raise exception '行き方の写真は20枚までです' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke execute on function public.check_photo_limit() from public, anon, authenticated;
drop trigger if exists room_photos_limit on room_photos;
create trigger room_photos_limit before insert on room_photos for each row execute function public.check_photo_limit();

-- 変更履歴
drop trigger if exists room_photos_audit on room_photos;
create trigger room_photos_audit after insert or update or delete on room_photos for each row execute function public.write_audit();

-- ───────── 4. テストの後片付けに写真の行を加える（ファイル本体はテストが Storage の API で消す） ─────────
drop function if exists public.delete_test_data();
create or replace function public.delete_test_data()
returns table (n_reservations int, n_closures int, n_rooms int, n_hall_extras int, n_lessons int, n_teachers int, n_bills int, n_visits int, n_absences int, n_photos int)
language plpgsql security definer set search_path = public
as $$
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  delete from room_photos where path like '\_\_TEST\_\_/%';
  get diagnostics n_photos = row_count;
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
