-- 023: 会場費の請求を、プラン（月2・3・4回）がなくても作る
-- Supabase の SQL Editor に貼って Run。既存の請求・定期レッスン・予約は変わりません。何度実行しても同じ結果になります。
--
-- ・これまで generate_lesson_bills は「プランか会場費が未設定の定期レッスン」の請求を作らなかった。
--   プランは任意にし、会場費さえ入っていれば請求を作る（プランがないときの請求の plan_count は null。lesson_bills.plan_count はもともと null を許す）
-- ・すでにある請求は、そのまま。プランがなくて作られていなかった月の請求は、売上の「会場費」をその月で開いたときに作られる
--   （作るのは今月・来月分まで。過去の月は、開いたときに足りない分が作られる）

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
    if l.venue_fee is null then   -- 会場費さえあれば作る（プランは任意）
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
