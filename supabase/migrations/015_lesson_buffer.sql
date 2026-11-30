-- 015: 定期レッスンの前後の余白（一般の画面ではグレーで選べない）と、駐車場の案内（フェーズ③）
-- Supabase の SQL Editor に貼って Run。既存のデータは変わりません。何度実行しても同じ結果になります。
--
-- ・一般の予約（create_reservation）は、定期レッスン（仮押さえ・確定とも）の前後の余白にかかる時間を受け付けない。
--   余白は設定 shop_settings.lesson_buffer_min（既定30分）。同じ部屋だけ。管理者の登録（reservations への直接の追加）は影響を受けない＝詰めて入れられる
-- ・public_lesson_info：一般の予約画面に出す「余白の帯」と「駐車場が利用できない時間帯」だけを返す（名前・講師・台数は返さない）

-- ───────── 1. 一般の予約：定期レッスンの前後の余白は受け付けない ─────────
create or replace function public.create_reservation(
  p_room_id  int,
  p_start_at timestamptz,
  p_end_at   timestamptz,
  p_name     text,
  p_school   text default null,
  p_source   text default null,
  p_people   int  default 1
) returns bigint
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
begin
  p_name   := btrim(coalesce(p_name, ''));
  p_school := nullif(btrim(coalesce(p_school, '')), '');
  p_source := nullif(btrim(coalesce(p_source, '')), '');
  p_people := coalesce(p_people, 1);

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

  select public_charge into v_charge from price_settings where id = 1;
  if coalesce(v_charge, true) then
    insert into reservations (room_id, start_at, end_at, name, school, source, people)
    values (p_room_id, p_start_at, p_end_at, p_name, p_school, p_source, p_people)
    returning id into v_id;
  else
    insert into reservations (room_id, start_at, end_at, name, school, source, people, payment, price_override)
    values (p_room_id, p_start_at, p_end_at, p_name, p_school, p_source, p_people, 'free', 0)
    returning id into v_id;
  end if;
  return v_id;
end;
$$;
revoke execute on function public.create_reservation(int, timestamptz, timestamptz, text, text, text, int) from public, anon, authenticated;
grant execute on function public.create_reservation(int, timestamptz, timestamptz, text, text, text, int) to anon, authenticated;

-- ───────── 2. 一般の画面に出す情報（時間帯だけ） ─────────
-- kind = 'buffer'      ：公開中の部屋の、定期レッスンの前後の余白（room_id・start_at・end_at）
-- kind = 'parking_busy'：定期レッスンの駐車場の合計（前後の余白を含む）が、案内の切り替え台数（parking_notice_threshold）を超える時間帯
--                        （room_id は null。台数そのものは返さない）
-- 範囲は最大31日。キャンセル・開放・削除した回は含まない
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
       where r.lesson_id is not null and r.parking > 0 and r.deleted_at is null and r.status not in ('cancelled', 'released')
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
