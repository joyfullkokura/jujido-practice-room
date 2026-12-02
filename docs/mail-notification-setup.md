# 予約が入ったときのメール通知：設定の手順

migration 022 を SQL Editor で実行したあと、次の順で進めます。**Resend のキーを入れるまでは、メールは送られません**（予約の記録だけが残ります）。

## 1. Resend のキーを作る
1. Resend にログインし、API Keys → Create API Key（権限は「Sending access」で足ります）。
2. 表示されたキー（`re_...`）を、**このとき1回だけ**コピーする。**コード・チャット・GitHub には貼らない**。

## 2. 合言葉を決める（Edge Function を呼ぶときの確認用）
- 自分で決めた長い文字列（例：ランダムな30文字以上）。Resend のキーとは別のもの。
- 同じ文字列を、次の **2か所**に入れる（手順 3 と 5）。

## 3. Edge Function を作る（ダッシュボードのエディタに貼る方法）
1. Supabase のダッシュボード → **Edge Functions** → **Deploy a new function** → **Via Editor**。
2. 名前は **`notify-reservation`**（URL に使われます）。
3. エディタの中身を全部消し、[supabase/functions/notify-reservation/index.ts](../supabase/functions/notify-reservation/index.ts) の中身をそのまま貼る。
4. **Deploy**。
5. 画面に出る URL（`https://<プロジェクト>.supabase.co/functions/v1/notify-reservation`）を控える。

## 4. Secrets に入れるもの（Edge Functions → Secrets）
| 名前 | 値 |
|---|---|
| `RESEND_API_KEY` | 手順 1 の Resend のキー |
| `WEBHOOK_SECRET` | 手順 2 の合言葉 |

（`SUPABASE_URL` などは自動で入ります。**service_role キーはどこにも入れません**。）

## 5. DB 側に合言葉を入れる（SQL Editor）
```sql
select vault.create_secret('ここに手順2の合言葉', 'notify_webhook_secret');
```
（すでにある場合は、`vault.update_secret` か Dashboard の Vault 画面で更新します。この SQL は**コミットしません**。）

## 6. 拡張を有効にする（まだなら）
Database → Extensions で **pg_net** と **pg_cron** を有効にする（022 の実行で自動で有効になることもあります）。

## 7. 管理画面で設定する
設定 →「通知・予約の制限」：
- **宛先**：最初は Resend に登録した自分のメールアドレス
- **差出人**：そのまま（`onboarding@resend.dev`。Resend の既定。宛先は Resend のアカウントのアドレスだけに限られます）
- **件名の頭**：`[テスト]`
- **Edge Function の URL**：手順 3 の URL
- 保存 →「**テストメールを送る**」→ 1〜2分後に「状態を更新」で、記録が「送信済み」になる
- うまくいったら「通知をオンにする」にチェックして保存

## 8. 本番に切り替える（ドメインの確認ができたら）
1. Resend → Domains で、**`notify.jujido319.com`** のようなサブドメインを追加する（普段のメールに使っているドメイン本体の SPF は触らない）。
2. 表示された DNS レコード（SPF・DKIM）を、DNS の管理画面に追加する。
3. Resend で Verified になったら、管理画面の設定で、
   - 差出人を `十字堂 予約通知 <notify@notify.jujido319.com>` に
   - 宛先を `music@jujido319.com` に
   - 件名の頭を空に
   して保存する。コードの変更は要りません。

## 困ったとき
- 記録が「失敗」：理由が記録の下に出ます（宛先・URL・合言葉の未設定／Resend が断った、など）。直したら「再送」。
- 5分・10分後に自動で再送されます（最大3回）。
- 「上限で停止」：1時間の上限（既定20通）を超えたため。予約は通っています。「再送」で、必要なものだけ送れます。
