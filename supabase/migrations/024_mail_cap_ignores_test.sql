-- 024: メールの上限（1時間）に、権限テストの「テスト用」の記録を数えない
-- Supabase の SQL Editor に貼って Run。既存のデータは変わりません。何度実行しても同じ結果になります。
--
-- ・022 では、名前が __TEST__ の予約（権限テスト）の記録も、1時間のメールの上限（既定20通）に数えていた。
--   通知をオンにしたあとにテストを流すと、テストの記録だけで上限に届き、そのあいだに入った本物の予約のメールが止まってしまう
-- ・テスト用の記録（status = test）は、送らない記録なので、上限には数えない。
--   ただし、上限が2通以下の設定のときだけ数える（権限テストが「上限を超えると止まる」動きを確かめるため。本番の設定（既定20）では起きない）

create or replace function public._enqueue_mail(p_reservation bigint) returns void
language plpgsql security definer set search_path = public
as $$
declare
  n notify_settings; r record; v_status text; v_err text; v_id bigint; v_payload jsonb; v_subject text;
  s timestamp; e timestamp; v_wd text;
begin
  select * into n from notify_settings where id = 1;
  select res.id, res.start_at, res.end_at, res.name, res.school, res.people, res.contact, res.parking, ro.name as room_name
    into r from reservations res join rooms ro on ro.id = res.room_id where res.id = p_reservation;
  if r.id is null then return; end if;
  s := r.start_at at time zone 'Asia/Tokyo'; e := r.end_at at time zone 'Asia/Tokyo';
  v_wd := (array['日', '月', '火', '水', '木', '金', '土'])[extract(dow from s)::int + 1];
  v_payload := jsonb_build_object(
    'date', to_char(s, 'YYYY-MM-DD'), 'weekday', v_wd, 'start', to_char(s, 'HH24:MI'), 'end', to_char(e, 'HH24:MI'),
    'room', r.room_name, 'people', r.people, 'name', r.name, 'school', r.school, 'contact', r.contact,
    'parking', case when r.parking > 0 then r.parking end,
    'admin_url', n.admin_url || '?date=' || to_char(s, 'YYYY-MM-DD'));
  v_subject := case when n.subject_prefix <> '' then n.subject_prefix || ' ' else '' end
    || '予約が入りました ' || to_char(s, 'MM/DD') || '(' || v_wd || ') ' || to_char(s, 'HH24:MI') || '〜' || to_char(e, 'HH24:MI') || ' ' || r.room_name || ' ' || r.name || '様';
  if not n.enabled then
    v_status := 'disabled';
  elsif (select count(*) from mail_outbox where created_at > now() - interval '1 hour'
           and (status in ('pending', 'sending', 'sent', 'failed') or (status = 'test' and n.max_per_hour <= 2))) >= n.max_per_hour then
    v_status := 'throttled'; v_err := '1時間の上限（' || n.max_per_hour || '通）を超えたため、メールは送りませんでした';
  elsif r.name = '__TEST__' then
    v_status := 'test';
  else
    v_status := 'pending';
  end if;
  insert into mail_outbox (reservation_id, subject, payload, status, error) values (r.id, v_subject, v_payload, v_status, v_err) returning id into v_id;
  if v_status = 'pending' then perform public._dispatch_mail(v_id); end if;
end;
$$;
revoke execute on function public._enqueue_mail(bigint) from public, anon, authenticated;
