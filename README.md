# 十字堂楽器店 練習室予約

Next.js 16 (App Router) + Supabase + Tailwind CSS。本番: https://jujido-practice-room.vercel.app （main に push すると Vercel が自動デプロイ）

- 予約画面: `/`　管理者ページ: `/admin`（Supabase Auth のメール＋パスワード。admins に登録されたユーザーのみ）

## DB（Supabase の SQL Editor で、上から順に1回ずつ実行）
1. `supabase/schema.sql`（初回のみ）
2. `supabase/migrations/001_multi_slot.sql` … 連続枠の予約（予約は関数 `create_reservation` 経由のみ）
3. `supabase/migrations/002_rooms.sql` … 複数の部屋（色・定員・説明・並び順・公開/非公開）
4. `supabase/migrations/003_time_range.sql` … 予約を開始〜終了（15分単位）で保持、重複は排他制約で防止
5. `supabase/migrations/004_admin.sql` … 管理者（admins / is_admin）、営業時間、予約不可枠
6. `supabase/migrations/005_booking_fields.sql` … 予約の区分・講師・コース・人数・支払状況など、仮予約／利用済み、削除（論理削除）、8教室（非公開）
7. `supabase/migrations/006_pricing_series.sql` … 料金設定・ホール楽器、料金計算（quote_price）と予約への記録、定期レッスン（create_series）、空き教室検索（search_free_rooms）
8. `supabase/migrations/007_revoke_anon_functions.sql` … 管理者用の関数（料金計算・定期登録・空き検索）を一般の人から呼べないようにする
9. `supabase/migrations/008_audit_settings.sql` … 変更履歴（audit_log・トリガーで自動記録、管理者だけ閲覧、書き換え不可）、集計・予約表の時間帯の設定（shop_settings）
10. `supabase/migrations/009_rooms_public_quote.sql` … 試作用の「2階 練習室A／B」と予約を削除、8教室を公開（一覧で指定）、一般向け料金関数（public_quote）
11. `supabase/migrations/010_public_people.sql` … 一般の予約で人数を選べるように（create_reservation・public_quote に人数。定員を超える人数は拒否）
12. `supabase/migrations/011_test_data_cleanup.sql` … テストデータ（__TEST__・2099年）の一括削除と、テストの最後に呼ぶ削除関数（delete_test_data・管理者のみ）
13. `supabase/migrations/012_lessons.sql` … 講師マスタ・定期レッスン（lessons）・1年分の仮押さえと自動延長・駐車場の上限（前後の余白を含む）・既存の定期予約（series_id）の移行・設定（余白・駐車場）
14. `supabase/migrations/013_lesson_months.sql` … 予約状況「開放」、月末の実施日の確定（confirm_lesson_months）、臨時変更（move_lesson_session / unmove_lesson_session）
15. `supabase/migrations/014_lesson_warn_day.sql` … 「チェックの外し忘れ」の警告を出し始める日（毎月・既定20日）を設定で変える
16. `supabase/migrations/015_lesson_buffer.sql` … 定期レッスンの前後の余白（一般の予約は拒否）、一般画面向けの余白・駐車場の案内（public_lesson_info）
17. `supabase/migrations/016_lesson_bills.sql` … 会場費の請求・入金管理（lesson_bills・generate_lesson_bills）。金額は税込のまま、作った時点の内容を写す
18. `supabase/migrations/017_visits_absences.sql` … 一般来店の行（来店予定 visits・不在 absences。管理者だけ。来店の車は駐車場の上限の判定に入れない）
19. `supabase/migrations/018_single_lesson_parking.sql` … 単発の「通常レッスン」にも駐車場の台数（上限・一般画面の案内・一般来店の帯に入る）
20. `supabase/migrations/019_room_photos.sql` … 教室の写真・入口から2階までの行き方の写真（Storage の公開バケット room-photos、一覧 room_photos。書き込みは管理者だけ）
21. `supabase/migrations/020_photo_path_safe_and_test_cleanup.sql` … 写真の場所の制約（なければ足す）、テストデータの後片付けを確実に（__TEST__ の教室・定期レッスン・請求・仮押さえ）
22. `supabase/migrations/021_reservation_contact.sql` … 一般の予約フォームの連絡先（任意・100文字まで・管理者だけが読める）。create_reservation に p_contact を追加
23. `supabase/migrations/022_mail_outbox_and_limits.sql` … 予約が入ったときのメール通知（送信待ちの記録・設定・Edge Function への呼び出し・再送）と、いたずら対策（先に取れる日数・同じ接続元からの件数）。設定の手順は docs/mail-notification-setup.md
24. `supabase/migrations/023_bills_without_plan.sql` … 会場費の請求を、プラン（月2・3・4回）がなくても作る（会場費さえあればよい）
25. `supabase/migrations/024_mail_cap_ignores_test.sql` … メールの1時間の上限に、権限テストの「テスト用」の記録を数えない（本物の予約のメールが止まらないように）
26. `supabase/migrations/025_customer_cancel.sql` … お客さんが自分で予約を取り消せる仕組み（取り消しコード・/cancel・期限の設定・失敗の回数の上限）と、お客さん向けの確認メール（任意・スイッチ式）。Edge Function の貼り替えは docs/mail-notification-setup.md
27. `supabase/migrations/026_public_config_cancel_deadline.sql` … 一般の画面向けの設定（public_config）に、取り消せる期限を足す
28. `supabase/migrations/027_lesson_overlap_and_parking_warning.sql` … 同じ部屋・同じ時間に、定期レッスンを2件まで重ねられる（3件目・定期レッスン以外との重なりは今までどおり拒否。排他制約＋トリガー）、駐車場の上限は拒否せず警告だけ（計算は今のまま）
29. `supabase/migrations/028_notices.sql` … 一般の予約画面の一番上に出す「お知らせ」（notices：一般は表示するものだけ読める・書き込みは管理者だけ・https のリンクのみ・文は40字まで・変更履歴に残る）
30. `supabase/migrations/029_lesson_scope_edit_delete.sql` … 前後の余白を5分単位に（本番は 30 → 5）、定期レッスンの駐車場の台数をあとから変更・回の削除を「この回のみ／この回以降／すべて」から選ぶ（会場費の請求がある月の回は残す）
31. `supabase/migrations/030_lesson_5min_billed_delete_endless.sql` … 定期レッスンの時刻を5分単位に（定期レッスンの行だけ。一般の予約は15分単位のまま）、請求のある月の回も削除できる（入金済みの月だけ残す）、編集で「無期限／終了日」を変えられる

管理者の追加（SQL Editor）: `insert into admins (user_id) select id from auth.users where email = '…' on conflict do nothing;`

## ローカル開発
1. `.env.local` に `NEXT_PUBLIC_SUPABASE_URL` と `NEXT_PUBLIC_SUPABASE_KEY`（publishable key）
2. `npm install` → `npm run dev` → http://localhost:3000

## 確認用スクリプト
- 権限テスト: `node --env-file=.env.local --env-file=.env.test.local scripts/test-security.mjs`（.env.test.local に TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD / TEST_USER_EMAIL / TEST_USER_PASSWORD）（最後にテストデータを自動で削除）
  - テスト予約は 2099 年に入る。削除: `delete from reservations where name = '__TEST__';`
- 画面の動作テスト（ドラッグ選択・時刻リスト。サンプルデータ使用）: `npm run dev` を起動して `node scripts/test-ui.mjs`
- 管理画面のスクリーンショット（サンプルデータ使用）: `npm run dev` を起動して `node scripts/screenshot-admin.mjs <保存先>`
- スクリーンショット: `node scripts/screenshot.mjs http://localhost:3000 screenshots [2026-11-27T15:20:00+09:00] [--mock]`（--mock はサンプルデータで表示）
  （初回は `npx playwright install chromium`）

流入元の計測: QRコードのURLを `https://<ドメイン>/?from=○○中` にする
