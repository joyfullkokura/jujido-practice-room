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

---

## 追加（migration 025）：お客さんによる取り消し・お客さん向けの確認メール

### Edge Function の貼り替え（先にやる）
お客さん向けの確認メールと、取り消しの通知に対応するため、`notify-reservation` を貼り替えます。**新しい版は、今までの呼び出しもそのまま受け付ける**ので、migration 025 より先に貼り替えて大丈夫です。
1. Supabase のダッシュボード → **Edge Functions** → `notify-reservation` を開く。
2. エディタの中身を全部消し、[supabase/functions/notify-reservation/index.ts](../supabase/functions/notify-reservation/index.ts) の中身を貼る（Ctrl+A → Ctrl+C でコピー）。
3. **Deploy**。Verify JWT は、オフのまま（今までと同じ）。Secrets は、今までと同じ（変更なし）。

変更点（新しい版）：
- メールの種類（`kind`）に対応：お店向け（予約が入った／お客さんが取り消した）と、お客さん向け（確認メール＋予約の確認・取り消しページへのリンク）。`kind` がない古い呼び出しは、これまでどおり「予約が入りました」。
- 宛先は、1つのメールアドレスだけ（複数・改行・コンマ・「<>」・空白を含むものは断る）。件名にも改行を入れさせない。
- お客さん向けには、連絡先・管理画面のリンクは載せない。「ご予約の確認・取り消しは、こちらから」のリンクは、`https://…/cancel#コード` の形だけを載せる。名前などは、HTML を無害化して載せる。

### お客さん向けの確認メールをオンにする（ドメインの確認が終わってから）
1. Resend で、送信用のドメイン（`notify.jujido319.com` など）の確認（DNS）が終わったことを確かめる。
2. 管理画面 → 設定 →「通知・予約の制限」で、「差出人」を、そのドメインのアドレスにして保存する（宛先・件名の頭も本番の値に）。
3. 同じ画面の「お客さん向けの確認メール」の **「オンにする」** にチェックして保存する。
   - **オンになるまで**：予約フォームに、メールアドレスの欄は出ません（案内も出しません）。確認メールも送りません（記録に「送らず」と残ります）。
   - **オンにすると**：予約フォームに「メールアドレス（任意）」が出て、入れたお客さんに確認メール（予約の内容と、予約の確認・取り消しページへのリンク）が1通届きます。
4. 上限（1時間あたり）は、同じ画面で変えられます。接続元は1時間5通、宛先は1日3通まで（固定）。
5. 「お店のサイトのアドレス」は、予約の確認・取り消しページのリンクのもとになります（`https://jujido-practice-room.vercel.app`）。独自のアドレスにしたら、ここも直してください。
