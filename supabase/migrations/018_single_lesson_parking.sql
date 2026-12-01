-- 018: 単発の「通常レッスン」にも駐車場の台数（フェーズ⑤の続き）
-- Supabase の SQL Editor に貼って Run。既存のデータは変わりません（いまの予約は台数0のまま）。何度実行しても同じ結果になります。
--
-- ・これまで駐車場の台数を数えていたのは、定期レッスンの回（lesson_id がある予約）だけだった。
--   区分が「通常レッスン」の単発の予約にも台数（reservations.parking）を持たせ、同じ条件で数える：
--     上限（parking_limit）での拒否／一般画面の案内（public_lesson_info）／管理画面の一般来店の帯
-- ・前後の余白（lesson_buffer_min）は駐車場の利用時間として単発にも含める。
--   一般の予約画面でグレーにして選べなくする「部屋の余白」は、これまでどおり定期レッスンだけ（015 のまま）
-- ・台数を直接書き込めるのは管理者だけ（列の権限）。通常レッスン以外の区分で台数を入れると、DB が拒否する

-- ───────── 1. 管理者が台数を書き込めるようにする（lesson_id などは今までどおり書けない） ─────────
grant insert (parking) on reservations to authenticated;
grant update (parking) on reservations to authenticated;

-- ───────── 2. 台数の計算：定期レッスンの回＋区分が通常レッスンの予約 ─────────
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
     where o.parking > 0 and (o.lesson_id is not null or o.category = 'lesson') and o.id <> coalesce(p_exclude, -1)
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
  -- 駐車場の台数を入れられるのは、定期レッスンの回か、区分が「通常レッスン」の予約だけ
  if new.parking > 0 and new.lesson_id is null and new.category <> 'lesson' then
    raise exception '駐車場の台数を入れられるのは通常レッスンだけです' using errcode = '23514';
  end if;
  if new.parking > 0 and (new.lesson_id is not null or new.category = 'lesson')
     and new.status not in ('cancelled', 'released') and new.deleted_at is null then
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

-- ───────── 3. 一般画面向けの「利用できない時間帯」にも同じ条件 ─────────
create or replace function public.public_lesson_info(p_from date, p_to date)
returns table (kind text, room_id int, start_at timestamptz, end_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$
declare
  v_buf interval;
  v_th int;
  v_from timestamptz := (p_from::timestamp at time zone 'Asia/Tokyo');
  v_to timestamptz := ((p_to + 1)::timestamp at time zone 'Asia/Tokyo');
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 31 then
    raise exception '日付の範囲は31日までです';
  end if;
  select make_interval(mins => ss.lesson_buffer_min), ss.parking_notice_threshold into v_buf, v_th from shop_settings ss where ss.id = 1;
  v_buf := coalesce(v_buf, interval '30 minutes');
  v_th := coalesce(v_th, 4);

  -- 余白の帯（レッスンの前と後。公開中の部屋だけ）
  if v_buf > interval '0' then
    return query
      select 'buffer'::text, r.room_id, r.start_at - v_buf, r.start_at
        from reservations r join rooms rm on rm.id = r.room_id and rm.is_public
       where r.lesson_id is not null and r.deleted_at is null and r.status not in ('cancelled', 'released')
         and r.start_at - v_buf < v_to and r.end_at + v_buf > v_from
      union all
      select 'buffer'::text, r.room_id, r.end_at, r.end_at + v_buf
        from reservations r join rooms rm on rm.id = r.room_id and rm.is_public
       where r.lesson_id is not null and r.deleted_at is null and r.status not in ('cancelled', 'released')
         and r.start_at - v_buf < v_to and r.end_at + v_buf > v_from;
  end if;

  -- 駐車場が利用できない時間帯（台数の合計が切り替え台数を超える区間）
  return query
    with b as (
      select r.start_at - v_buf as s, r.end_at + v_buf as e, r.parking as n
        from reservations r
       where (r.lesson_id is not null or r.category = 'lesson') and r.parking > 0 and r.deleted_at is null and r.status not in ('cancelled', 'released')
         and r.start_at - v_buf < v_to and r.end_at + v_buf > v_from),
    pts as (select b.s as t from b union select b.e from b),
    segs as (select pts.t as s, lead(pts.t) over (order by pts.t) as e from pts)
    select 'parking_busy'::text, null::int, segs.s, segs.e
      from segs
     where segs.e is not null
       and (select sum(b.n) from b where b.s <= segs.s and segs.e <= b.e) > v_th
     order by segs.s;
end;
$$;
revoke execute on function public.public_lesson_info(date, date) from public, anon, authenticated;
grant execute on function public.public_lesson_info(date, date) to anon, authenticated;
