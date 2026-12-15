-- 029: 定期レッスンの管理（前後の余白を5分単位に／駐車場の台数をあとから変更／回の削除を3つから選ぶ）
-- Supabase の SQL Editor に貼って Run。既存の予約・定期レッスン・請求・履歴は消えません。何度実行しても同じ結果になります。
--
-- ■ 1. 前後の余白（shop_settings.lesson_buffer_min）
--   ・15分単位の制約を、5分単位にゆるめる（0〜180分）。管理画面の「設定 → 定期レッスン」で変えられる（前も後も同じ値）
--   ・本番の値は、いまが 30（以前の既定）のときだけ 5 にする（店が自分で別の値にしていたら、触らない）
--   ・駐車場の台数は、予約の行には「台数」だけを持ち、余白は計算のたびに設定から足す（_parking_total・一般画面向けの public_lesson_info）。
--     そのため、設定を変えれば、今ある今後のレッスンの計算も、すぐ新しい余白になる（古い押さえが残ることはなく、再計算の処理は要らない）
-- ■ 2. 駐車場の台数をあとから変更：set_lesson_parking(回, 範囲, 台数, 確認だけ)
--   範囲＝ one（この回のみ）／ from（この回以降。定期レッスン本体の台数も変わる）／ all（すべて＝今日以降の回。定期レッスン本体の台数も変わる）
--   上限を超えても拒否しない（警告用に、超える回の数と最大の台数を返す）。変更履歴（audit_log）には、予約・定期レッスンの更新として残る
-- ■ 3. 回の削除を3つから選ぶ：delete_lesson_sessions(回, 範囲, 過去も, 確認だけ)
--   範囲＝ one（この回のみ）／ from（この回以降。定期レッスンは、その前の日で終わりにして、自動の延長を止める）／ all（すべて。既定は今日以降。過去も消すときだけ p_include_past）
--   消し方は今までと同じ論理削除（deleted_at）。その回の駐車場の押さえ（台数）も一緒に消える（削除済みは数えない）
--   会場費の請求（lesson_bills）がある月の回は、請求の元になっているので削除せずに残す（件数と月を返す）
--   履歴（audit_log）には、予約の更新として残る

-- ───────── 1. 前後の余白：5分単位 ─────────
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.shop_settings'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) like '%lesson_buffer_min%' and conname <> 'shop_settings_lesson_buffer_5min_check' loop
    execute format('alter table public.shop_settings drop constraint %I', c.conname);
  end loop;
  if not exists (select 1 from pg_constraint where conrelid = 'public.shop_settings'::regclass and conname = 'shop_settings_lesson_buffer_5min_check') then
    alter table public.shop_settings add constraint shop_settings_lesson_buffer_5min_check
      check (lesson_buffer_min between 0 and 180 and lesson_buffer_min % 5 = 0);
  end if;
end $$;

update public.shop_settings set lesson_buffer_min = 5 where id = 1 and lesson_buffer_min = 30;

-- ───────── 2. 駐車場の台数をあとから変更 ─────────
create or replace function public._lesson_scope_rows(p_reservation bigint, p_scope text)
returns table (id bigint, start_at timestamptz, end_at timestamptz, status text, lesson_id bigint)
language plpgsql stable security definer set search_path = public
as $$
declare
  t record;
  v_orig timestamptz;
begin
  select r.* into t from reservations r where r.id = p_reservation and r.deleted_at is null;
  if not found or t.lesson_id is null then raise exception '定期レッスンの回ではありません' using errcode = 'P0001'; end if;
  if p_scope not in ('one', 'from', 'all') then raise exception '範囲は one・from・all のどれかです' using errcode = 'P0001'; end if;
  v_orig := coalesce(t.moved_from, t.start_at);   -- 臨時変更した回は、元の日で数える
  return query
    select r.id, r.start_at, r.end_at, r.status, r.lesson_id from reservations r
     where r.lesson_id = t.lesson_id and r.deleted_at is null
       and (   (p_scope = 'one'  and r.id = t.id)
            or (p_scope = 'from' and coalesce(r.moved_from, r.start_at) >= v_orig)
            or (p_scope = 'all'));
end;
$$;
revoke execute on function public._lesson_scope_rows(bigint, text) from public, anon, authenticated;

create or replace function public.set_lesson_parking(p_reservation bigint, p_scope text, p_parking int, p_dry_run boolean default true)
returns table (n_target int, n_changed int, n_over int, max_total int, parking_limit int, first_day date, last_day date)
language plpgsql security definer set search_path = public
as $$
declare
  v_today timestamptz := (date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo');
  v_lim int;
  v_lesson bigint;
  x record;
  v_total int;
  ids bigint[] := '{}';
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  if p_parking is null or p_parking < 0 or p_parking > 20 then raise exception '駐車場の台数は 0〜20 の間にしてください' using errcode = '23514'; end if;
  perform pg_advisory_xact_lock(7001);
  select ss.parking_limit into v_lim from shop_settings ss where ss.id = 1;   -- 戻り値にも parking_limit があるので、別名で修飾する
  v_lim := coalesce(v_lim, 9);
  n_target := 0; n_changed := 0; n_over := 0; max_total := 0; parking_limit := v_lim; first_day := null; last_day := null;
  -- 対象：予定・確定の回。「この回以降」「すべて」は、今日以降の回だけ（過去の回の台数は意味がないので触らない）
  for x in
    select s.*, r.parking as cur from public._lesson_scope_rows(p_reservation, p_scope) s join reservations r on r.id = s.id
     where s.status in ('tentative', 'confirmed') and (p_scope = 'one' or s.start_at >= v_today) order by s.start_at loop
    v_lesson := x.lesson_id;
    n_target := n_target + 1;
    if x.cur is distinct from p_parking then n_changed := n_changed + 1; end if;
    ids := ids || x.id;
    v_total := public._parking_total(x.start_at, x.end_at, p_parking, x.id);   -- この回を新しい台数にしたときの、前後の余白を含む最大の合計
    max_total := greatest(max_total, v_total);
    if p_parking > 0 and v_total > v_lim then n_over := n_over + 1; end if;
    first_day := coalesce(first_day, (x.start_at at time zone 'Asia/Tokyo')::date);
    last_day := (x.start_at at time zone 'Asia/Tokyo')::date;
  end loop;
  if v_lesson is null then   -- 対象の回がない：回そのものを調べて、定期レッスンを特定する
    select r.lesson_id into v_lesson from reservations r where r.id = p_reservation and r.deleted_at is null;
  end if;
  if not p_dry_run then
    update reservations set parking = p_parking where id = any(ids) and parking is distinct from p_parking;
    -- 「この回以降」「すべて」：これから作る仮押さえ・今後の延長にも、新しい台数を使う
    if p_scope in ('from', 'all') and v_lesson is not null then
      update lessons set parking = p_parking where id = v_lesson and parking is distinct from p_parking;
    end if;
  end if;
  return next;
end;
$$;
revoke execute on function public.set_lesson_parking(bigint, text, int, boolean) from public, anon;
grant execute on function public.set_lesson_parking(bigint, text, int, boolean) to authenticated;

-- ───────── 3. 回の削除を3つから選ぶ ─────────
create or replace function public.delete_lesson_sessions(p_reservation bigint, p_scope text, p_include_past boolean default false, p_dry_run boolean default true)
returns table (n_delete int, n_keep int, n_past_free int, first_day date, last_day date, keep_months text)
language plpgsql security definer set search_path = public
as $$
declare
  v_today timestamptz := (date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo');
  v_today_d date := (now() at time zone 'Asia/Tokyo')::date;
  t record;
  x record;
  ids bigint[] := '{}';
  months text[] := '{}';
  v_orig date;
  v_end date;
begin
  if not is_admin() then raise exception '管理者だけが使えます'; end if;
  select r.* into t from reservations r where r.id = p_reservation and r.deleted_at is null;
  if not found or t.lesson_id is null then raise exception '定期レッスンの回ではありません' using errcode = 'P0001'; end if;
  n_delete := 0; n_keep := 0; n_past_free := 0; first_day := null; last_day := null; keep_months := '';
  for x in
    select s.*, (date_trunc('month', s.start_at at time zone 'Asia/Tokyo'))::date as mon,
           exists (select 1 from lesson_bills b where b.lesson_id = s.lesson_id and b.month = (date_trunc('month', s.start_at at time zone 'Asia/Tokyo'))::date) as billed
      from public._lesson_scope_rows(p_reservation, p_scope) s order by s.start_at loop
    -- 「すべて」の過去の回は、チェック（p_include_past）を入れたときだけ消す。入れないときは、対象にしない（残る件数にも数えない）
    if x.start_at < v_today and p_scope = 'all' and not p_include_past then
      if not x.billed then n_past_free := n_past_free + 1; end if;
      continue;
    end if;
    if x.billed then            -- 会場費の請求がある月の回は、請求の元になっているので残す
      n_keep := n_keep + 1;
      if not (to_char(x.mon, 'YYYY-MM') = any(months)) then months := months || to_char(x.mon, 'YYYY-MM'); end if;
      continue;
    end if;
    if x.start_at < v_today and p_scope = 'all' then n_past_free := n_past_free + 1; end if;   -- 消す過去の回（チェックあり）
    n_delete := n_delete + 1;
    ids := ids || x.id;
    first_day := coalesce(first_day, (x.start_at at time zone 'Asia/Tokyo')::date);
    last_day := (x.start_at at time zone 'Asia/Tokyo')::date;
  end loop;
  keep_months := array_to_string(months, ',');
  if not p_dry_run then
    update reservations set deleted_at = now() where id = any(ids);
    -- 「この回以降」「すべて」：その前の日で終わりにして、自動の延長を止める（定期レッスンの行そのものは、請求・履歴のために残す）
    if p_scope = 'from' then
      v_orig := (coalesce(t.moved_from, t.start_at) at time zone 'Asia/Tokyo')::date;
      v_end := v_orig - 1;
    elsif p_scope = 'all' then
      v_end := v_today_d - 1;
    end if;
    if v_end is not null then
      update lessons set auto_extend = false, ends_on = greatest(starts_on, least(coalesce(ends_on, v_end), v_end)) where id = t.lesson_id;
    end if;
  end if;
  return next;
end;
$$;
revoke execute on function public.delete_lesson_sessions(bigint, text, boolean, boolean) from public, anon;
grant execute on function public.delete_lesson_sessions(bigint, text, boolean, boolean) to authenticated;
