-- 021: 一般の予約フォームの「連絡先」（任意）
-- Supabase の SQL Editor に貼って Run。既存の予約・教室・料金・変更履歴は消えません（連絡先は今まで管理者が入れたものも含め、そのまま残ります）。何度実行しても同じ結果になります。
--
-- ・reservations.contact（連絡先）はすでにある（005）。管理者だけが読み書きできる列のまま。長さの上限を 60 → 100 文字にする
-- ・一般の人が連絡先を入れて予約できるよう、create_reservation に p_contact（任意）を足す。空でも予約できる
-- ・一般の人が見られる booked_slots・public_quote・public_lesson_info には、連絡先を出さない（もともと含まれていない。権限テストで確認する）

-- ───────── 1. 長さの上限（100文字） ─────────
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.reservations'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ~ 'char_length\(contact\)' and conname <> 'reservations_contact_len' loop
    execute format('alter table public.reservations drop constraint %I', c.conname);
  end loop;
  if not exists (select 1 from pg_constraint where conrelid = 'public.reservations'::regclass and conname = 'reservations_contact_len') then
    alter table public.reservations add constraint reservations_contact_len check (contact is null or char_length(contact) <= 100);
  end if;
end $$;

-- ───────── 2. 一般の予約：連絡先つき（015 の create_reservation に p_contact を足しただけ） ─────────
drop function if exists public.create_reservation(int, timestamptz, timestamptz, text, text, text, int);
create or replace function public.create_reservation(
  p_room_id  int,
  p_start_at timestamptz,
  p_end_at   timestamptz,
  p_name     text,
  p_school   text default null,
  p_source   text default null,
  p_people   int  default 1,
  p_contact  text default null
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
  p_contact := nullif(btrim(coalesce(p_contact, '')), '');
  if char_length(p_contact) > 100 then
    raise exception '連絡先は100文字以内で入力してください';
  end if;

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
    insert into reservations (room_id, start_at, end_at, name, school, source, people, contact)
    values (p_room_id, p_start_at, p_end_at, p_name, p_school, p_source, p_people, p_contact)
    returning id into v_id;
  else
    insert into reservations (room_id, start_at, end_at, name, school, source, people, contact, payment, price_override)
    values (p_room_id, p_start_at, p_end_at, p_name, p_school, p_source, p_people, p_contact, 'free', 0)
    returning id into v_id;
  end if;
  return v_id;
end;
$$;
revoke execute on function public.create_reservation(int, timestamptz, timestamptz, text, text, text, int, text) from public, anon, authenticated;
grant execute on function public.create_reservation(int, timestamptz, timestamptz, text, text, text, int, text) to anon, authenticated;
