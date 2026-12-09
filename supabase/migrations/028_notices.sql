-- 028: 一般向け予約画面の一番上に出す「お知らせ」（notices）
-- Supabase の SQL Editor に貼って Run。既存のデータは変わりません。何度実行しても同じ結果になります。
--   ・一般の人（ログインしていない人を含む）は、active（表示する）のお知らせの文・リンク先を読むだけ。書き込み・削除はできない
--   ・管理者だけが、追加・変更・削除、表示しないもの（active = false）の読み取りができる
--   ・文は全角40字まで（1文字以上）、「<」「>」は入れられない（画面でも文字だけで表示する）。リンク先は https:// で始まるものだけ
--   ・変更履歴（audit_log）に残る
--   ・新しい表なので、読み取りは列ごとに許可する（026 までの reservations と同じ形）

create table if not exists public.notices (
  id bigint generated always as identity primary key,
  body text not null,
  link_url text,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint notices_body_check check (char_length(btrim(body)) between 1 and 40 and body !~ '[<>]'),
  constraint notices_link_check check (link_url is null or (link_url ~ '^https://[^[:space:]<>"]+$' and char_length(link_url) <= 500))
);

alter table public.notices enable row level security;
revoke all on public.notices from anon, authenticated;
grant select (id, body, link_url, sort_order, active, created_at) on public.notices to anon, authenticated;
grant insert, update, delete on public.notices to authenticated;   -- 書き込みは、下の方針（管理者だけ）で絞る

drop policy if exists "notices public read active" on public.notices;
create policy "notices public read active" on public.notices for select to anon, authenticated using (active);
drop policy if exists "notices admin all" on public.notices;
create policy "notices admin all" on public.notices for all to authenticated using (is_admin()) with check (is_admin());

drop trigger if exists notices_audit on public.notices;
create trigger notices_audit after insert or update or delete on public.notices
  for each row execute function public.write_audit();
