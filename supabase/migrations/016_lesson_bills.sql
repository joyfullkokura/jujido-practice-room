-- 016: 会場費の請求・入金管理（フェーズ④）
-- Supabase の SQL Editor に貼って Run。既存の予約・教室・料金・変更履歴は消えません。何度実行しても同じ結果になります。
--
-- ・lesson_bills：定期レッスン×月で1行。講師が店に払う「会場費」の請求と入金（未収／入金済）を管理する
--   作った時点の内容（生徒・講師・プラン・月謝・会場費）を写して持つ。あとで定期の月謝・会場費を変えても、過去の請求は変わらない
-- ・会場費は1か月の定額（回数で按分しない）。月の途中の開始やお休みなどは、その請求の金額を管理者が直せる
-- ・generate_lesson_bills：その月の請求をまとめて作る（管理者のみ。何度呼んでも二重には作らない）

-- ───────── 1. 請求の表 ─────────
create table if not exists lesson_bills (
  id           bigserial primary key,
  lesson_id    bigint not null references lessons(id),
  month        date not null check (extract(day from month) = 1),         -- 対象の月（1日）
  student_name text not null,
  teacher      text,
  course       text,
  plan_count   smallint,
  monthly_fee  int check (monthly_fee >= 0),                              -- 月謝（円）。記録用
  venue_rate   numeric(5, 2) check (venue_rate between 0 and 100),        -- 会場費（月謝に対する%）
  venue_fee    int not null check (venue_fee >= 0),                       -- 会場費（円）＝講師から店への請求額
  status       text not null default 'unpaid' check (status in ('unpaid', 'paid')),   -- 未収／入金済
  paid_on      date,                                                      -- 入金日
  note         text check (char_length(note) <= 200),
  created_at   timestamptz not null default now(),
  unique (lesson_id, month),
  check (monthly_fee is null or venue_fee <= monthly_fee),
  check (status = 'paid' or paid_on is null)
);
create index if not exists lesson_bills_month_idx on lesson_bills (month);
alter table lesson_bills enable row level security;
revoke all on lesson_bills from anon, authenticated;
grant select on lesson_bills to authenticated;
-- 金額・入金・備考は直せる。追加（下の関数だけ）と削除はできない
grant update (monthly_fee, venue_rate, venue_fee, status, paid_on, note) on lesson_bills to authenticated;
drop policy if exists "admins read lesson bills"   on lesson_bills;
drop policy if exists "admins update lesson bills" on lesson_bills;
create policy "admins read lesson bills"   on lesson_bills for select to authenticated using (is_admin());
create policy "admins update lesson bills" on lesson_bills for update to authenticated using (is_admin()) with check (is_admin());

-- ───────── 2. その月の請求をまとめて作る ─────────
-- 対象：その月に実施する回（キャンセル・開放・削除を除く）が1回でもある定期レッスン。プランか会場費が未設定の定期は作らず、件数を返す
create or replace function public.generate_lesson_bills(p_month date)
returns table (created int, existing int, skipped int)
language plpgsql security definer set search_path = public
as $$
declare
  v_from timestamptz := (p_month::timestamp at time zone 'Asia/Tokyo');
  v_to timestamptz := ((p_month + interval '1 month')::timestamp at time zone 'Asia/Tokyo');
  l lessons;
  n_new int := 0; n_old int := 0; n_skip int := 0;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  if extract(day from p_month) <> 1 then raise exception '月の1日を指定してください'; end if;
  for l in select * from lessons ls
            where ls.starts_on < (p_month + interval '1 month')::date and (ls.ends_on is null or ls.ends_on >= p_month) order by ls.id loop
    if not exists (select 1 from reservations r where r.lesson_id = l.id and r.deleted_at is null and r.status not in ('cancelled', 'released')
                      and r.start_at >= v_from and r.start_at < v_to) then
      continue;
    end if;
    if exists (select 1 from lesson_bills b where b.lesson_id = l.id and b.month = p_month) then
      n_old := n_old + 1; continue;
    end if;
    if l.venue_fee is null or l.plan_count is null then
      n_skip := n_skip + 1; continue;
    end if;
    insert into lesson_bills (lesson_id, month, student_name, teacher, course, plan_count, monthly_fee, venue_rate, venue_fee)
    values (l.id, p_month, l.student_name, l.teacher, l.course, l.plan_count, l.monthly_fee, l.venue_rate, l.venue_fee);
    n_new := n_new + 1;
  end loop;
  created := n_new; existing := n_old; skipped := n_skip;
  return next;
end;
$$;
revoke execute on function public.generate_lesson_bills(date) from public, anon;
grant execute on function public.generate_lesson_bills(date) to authenticated;

-- ───────── 3. テストデータ削除の関数に請求を加える ─────────
drop function if exists public.delete_test_data();
create or replace function public.delete_test_data()
returns table (n_reservations int, n_closures int, n_rooms int, n_hall_extras int, n_lessons int, n_teachers int, n_bills int)
language plpgsql security definer set search_path = public
as $$
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  delete from lesson_bills where student_name = '__TEST__' and month >= '2099-01-01';
  get diagnostics n_bills = row_count;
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

-- ───────── 4. 変更履歴に請求を加える ─────────
drop trigger if exists lesson_bills_audit on lesson_bills;
create trigger lesson_bills_audit after insert or update or delete on lesson_bills
  for each row execute function public.write_audit();
