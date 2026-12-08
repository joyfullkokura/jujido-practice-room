-- 027: 同じ部屋・同じ時間に、定期レッスンを2件まで入れられるようにする／駐車場が上限を超えても、止めずに警告だけ出す
-- Supabase の SQL Editor に貼って Run。既存の予約・定期レッスン・請求・履歴は変わりません。何度実行しても同じ結果になります。
--
-- ■ 1. 重なりのルール
--   これまで：reservations_no_overlap_open（排他制約）が、同じ部屋で、有効な予約（キャンセル・開放・削除を除く）どうしの重なりをすべて禁止していた。
--   これから：
--     ・定期レッスンの回（lesson_id がある予約）どうしは、同時に2件まで重なってよい（どの時刻でも、重なる件数が2を超えない。ずれて重なる3件は拒否）
--     ・定期レッスンと、それ以外（一般貸出・単発・メンテナンスなど）の重なりは、今までどおり禁止
--     ・定期レッスン以外どうしの重なりも、今までどおり禁止
--   しくみ：排他制約は、定期レッスン以外どうしだけを見る形に変え（名前は同じ reservations_no_overlap_open）、
--           定期レッスンがからむ重なりと「3件目」は、トリガー（reservations_overlap）が見る。
--           どちらも、重なったときは、今までと同じエラー（23P01・同じ文言）を返す。トリガーは、書き込みを1つずつ順番に（advisory lock 7001）見るので、同時に登録されても、取りこぼさない
--   一般の予約画面（booked_slots）は、定期レッスンが1件でも入っている時間は、今までどおり予約できない
--   既存データへの影響：ゆるめるだけなので、今ある予約は、そのまま有効（いまは重なりがないので、2件重なった予約も、まだない）
-- ■ 2. 駐車場の上限
--   これまで：前後の余白を含めた台数の合計が上限を超えると、DB が拒否していた（check_parking・create_lesson・_place_lesson_holds）。
--   これから：拒否しない。台数の計算（前後の余白を含める）は、今のまま。
--     ・create_lesson（確認・登録）：上限を超える日は ok のまま、reason に「駐車場が9台を超えています（最大◯台）」を入れる（拒否は ok = false）。登録できる
--     ・一般のお客さん向けの「駐車場が利用できない時間帯」の案内（public_lesson_info）は、今までどおり
--     ・管理画面は、警告を出す（定期レッスンの登録の確認・単発の通常レッスン・臨時変更・ドラッグ移動）

-- ───────── 1. 定期レッスンがからむ重なりと、3件目を見るトリガー（先に作る） ─────────
create or replace function public._reservation_overlap_guard() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.deleted_at is not null or new.status in ('cancelled', 'released') then return new; end if;
  -- 部屋・時間・状態・定期レッスンかどうか、が変わらない更新（備考の変更など）は見ない
  if tg_op = 'UPDATE' and old.room_id = new.room_id and old.start_at = new.start_at and old.end_at = new.end_at
     and old.deleted_at is null and old.status not in ('cancelled', 'released') and (old.lesson_id is null) = (new.lesson_id is null) then
    return new;
  end if;
  perform pg_advisory_xact_lock(7001);   -- 同時に登録されても、取りこぼさない（駐車場・臨時変更・確定の処理と同じ番号）
  if new.lesson_id is null then
    -- 定期レッスン以外：定期レッスンと重なれば拒否（定期レッスン以外どうしは、排他制約が見る）
    if exists (select 1 from reservations r
                where r.room_id = new.room_id and r.id is distinct from new.id and r.lesson_id is not null
                  and r.deleted_at is null and r.status not in ('cancelled', 'released')
                  and tstzrange(r.start_at, r.end_at, '[)') && tstzrange(new.start_at, new.end_at, '[)')) then
      raise exception 'conflicting key value violates exclusion constraint "reservations_no_overlap_open"' using errcode = '23P01';
    end if;
    return new;
  end if;
  -- 定期レッスンの回：定期レッスン以外と重なれば拒否
  if exists (select 1 from reservations r
              where r.room_id = new.room_id and r.id is distinct from new.id and r.lesson_id is null
                and r.deleted_at is null and r.status not in ('cancelled', 'released')
                and tstzrange(r.start_at, r.end_at, '[)') && tstzrange(new.start_at, new.end_at, '[)')) then
    raise exception 'conflicting key value violates exclusion constraint "reservations_no_overlap_open"' using errcode = '23P01';
  end if;
  -- 定期レッスンどうしは、同時に2件まで：この回と重なる2件が、さらに互いに重なっていれば、3件が同時に重なる時刻がある → 拒否
  if exists (select 1 from reservations a join reservations b on a.id < b.id
              where a.room_id = new.room_id and b.room_id = new.room_id
                and a.id is distinct from new.id and b.id is distinct from new.id
                and a.lesson_id is not null and b.lesson_id is not null
                and a.deleted_at is null and b.deleted_at is null
                and a.status not in ('cancelled', 'released') and b.status not in ('cancelled', 'released')
                and tstzrange(a.start_at, a.end_at, '[)') && tstzrange(new.start_at, new.end_at, '[)')
                and tstzrange(b.start_at, b.end_at, '[)') && tstzrange(new.start_at, new.end_at, '[)')
                and tstzrange(a.start_at, a.end_at, '[)') && tstzrange(b.start_at, b.end_at, '[)')) then
    raise exception 'conflicting key value violates exclusion constraint "reservations_no_overlap_open"' using errcode = '23P01';
  end if;
  return new;
end;
$$;
revoke execute on function public._reservation_overlap_guard() from public, anon, authenticated;
drop trigger if exists reservations_overlap on reservations;
create trigger reservations_overlap before insert or update on reservations
  for each row execute function public._reservation_overlap_guard();

-- ───────── 2. 重なりの排他制約：定期レッスン以外どうしだけを見る（先に新しいものを作ってから古いものを外す。トリガーを先に作ってあるので、すき間はない） ─────────
do $$
begin
  -- すでに新しい形（lesson_id IS NULL つき）の reservations_no_overlap_open があれば、何もしない
  if not exists (select 1 from pg_constraint where conrelid = 'public.reservations'::regclass and conname = 'reservations_no_overlap_open'
                   and pg_get_constraintdef(oid) like '%lesson_id IS NULL%') then
    if not exists (select 1 from pg_constraint where conrelid = 'public.reservations'::regclass and conname = 'reservations_no_overlap_plain') then
      alter table reservations add constraint reservations_no_overlap_plain
        exclude using gist (room_id with =, tstzrange(start_at, end_at, '[)') with &&)
        where (status not in ('cancelled', 'released') and deleted_at is null and lesson_id is null);
    end if;
    alter table reservations drop constraint if exists reservations_no_overlap_open;   -- 古い制約（すべての予約どうし）
    alter table reservations rename constraint reservations_no_overlap_plain to reservations_no_overlap_open;
  end if;
end $$;

-- ───────── 3. 駐車場の上限で拒否しない（check_parking）：台数を入れられるのは通常レッスンだけ、の規則は、そのまま ─────────
create or replace function public.check_parking() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.parking > 0 and new.lesson_id is null and new.category <> 'lesson' then
    raise exception '駐車場の台数を入れられるのは通常レッスンだけです' using errcode = '23514';
  end if;
  return new;   -- 上限（parking_limit）を超えても、拒否しない。画面が警告を出す
end;
$$;
revoke execute on function public.check_parking() from public, anon, authenticated;

-- ───────── 4. 仮押さえを作る（内部用）：定期レッスン2件まで・駐車場は警告 ─────────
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
  v_warn text; v_total int;
begin
  -- この関数の戻り値にも id 列があるため、表の列は必ず別名で修飾する（修飾しないと 42702 "id is ambiguous"）
  select ss.parking_limit into v_lim from shop_settings ss where ss.id = 1;
  v_lim := coalesce(v_lim, 9);
  d := p_from + ((p_weekday - extract(dow from p_from)::int + 7) % 7);
  while d <= p_to loop
    s := (d + p_start) at time zone 'Asia/Tokyo';
    e := (d + p_end)   at time zone 'Asia/Tokyo';
    v_reason := null; v_id := null; v_warn := null;

    select bh.is_closed into v_closed from business_hours bh where bh.weekday = extract(dow from d)::int;
    if coalesce(v_closed, false) then v_reason := '定休日'; end if;
    if v_reason is null then
      select '予約不可（' || coalesce(c.reason, '休業') || '）' into v_reason from closures c
       where (c.room_id is null or c.room_id = p_room_id)
         and tstzrange(c.start_at, c.end_at, '[)') && tstzrange(s, e, '[)') limit 1;
    end if;
    -- 定期レッスン以外の予約（一般貸出・単発・メンテナンスなど）と重なる日は、外す
    if v_reason is null then
      select '重複：' || to_char(r.start_at at time zone 'Asia/Tokyo', 'FMHH24:MI') || '〜' || to_char(r.end_at at time zone 'Asia/Tokyo', 'FMHH24:MI') || ' ' || r.name
        into v_reason from reservations r
       where r.room_id = p_room_id and r.status not in ('cancelled', 'released') and r.deleted_at is null and r.lesson_id is null
         and tstzrange(r.start_at, r.end_at, '[)') && tstzrange(s, e, '[)') limit 1;
    end if;
    -- 定期レッスンどうしは、同時に2件まで：すでに重なって2件ある時間（3件目になる日）は、外す
    if v_reason is null then
      select '重複：' || to_char(b.start_at at time zone 'Asia/Tokyo', 'FMHH24:MI') || '〜' || to_char(b.end_at at time zone 'Asia/Tokyo', 'FMHH24:MI') || ' ' || b.name
        into v_reason from reservations a join reservations b on a.id < b.id
       where a.room_id = p_room_id and b.room_id = p_room_id and a.lesson_id is not null and b.lesson_id is not null
         and a.status not in ('cancelled', 'released') and a.deleted_at is null and b.status not in ('cancelled', 'released') and b.deleted_at is null
         and tstzrange(a.start_at, a.end_at, '[)') && tstzrange(s, e, '[)') and tstzrange(b.start_at, b.end_at, '[)') && tstzrange(s, e, '[)')
         and tstzrange(a.start_at, a.end_at, '[)') && tstzrange(b.start_at, b.end_at, '[)') limit 1;
    end if;
    -- 駐車場が上限を超える日は、外さずに、警告の文を reason に入れる（ok のまま。登録はできる）
    if v_reason is null and p_parking > 0 then
      v_total := public._parking_total(s, e, p_parking, null);
      if v_total > v_lim then v_warn := '駐車場が' || v_lim || '台を超えています（最大' || v_total || '台）'; end if;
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
      end;
    end if;

    day := d; ok := v_reason is null; reason := coalesce(v_reason, v_warn); id := v_id;
    return next;
    d := d + 7;
  end loop;
end;
$$;
revoke execute on function public._place_lesson_holds(bigint, int, int, time, time, int, date, date, jsonb, boolean) from public, anon, authenticated;

-- ───────── 5. 定期レッスンの登録：駐車場の上限で拒否しない（create_lesson） ─────────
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

  -- 駐車場が上限を超える日があっても、登録は止めない（確認の一覧で、その日に警告を出す。_place_lesson_holds が reason に入れる）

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
