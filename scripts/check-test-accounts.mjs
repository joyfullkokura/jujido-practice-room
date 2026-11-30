// テスト用アカウントの確認（値は表示しない）: node --env-file=.env.local --env-file=.env.test.local scripts/check-test-accounts.mjs
// ・TEST_ADMIN_*：ログインできるか／管理者として登録されているか
// ・TEST_USER_* ：ログインできるか／管理者ではないか（権限テストは「管理者でない人」として使う）
import { createClient } from "@supabase/supabase-js";

const e = process.env;
let bad = 0;
const say = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? "✅" : "❌"} ${msg}`); };

for (const [name, wantAdmin] of [["TEST_ADMIN", true], ["TEST_USER", false]]) {
  const email = e[`${name}_EMAIL`], password = e[`${name}_PASSWORD`];
  if (!email || !password) { say(false, `${name}: .env.test.local に ${name}_EMAIL / ${name}_PASSWORD がありません`); continue; }
  const c = createClient(e.NEXT_PUBLIC_SUPABASE_URL, e.NEXT_PUBLIC_SUPABASE_KEY, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) {
    say(false, `${name}: ログインできません（${error.code ?? error.status} ${error.message}）。メールアドレスの綴り・パスワード・Authentication の Users にいるか／メール確認済みかを確認してください`);
    continue;
  }
  say(true, `${name}: ログインできる`);
  const { data } = await c.rpc("is_admin");
  say(data === wantAdmin, wantAdmin ? `${name}: 管理者として登録されている` : `${name}: 管理者ではない（正しい。管理者だと「できないこと」の確認が本物の書き込みになるため）`);
  await c.auth.signOut();
}
process.exit(bad ? 1 : 0);
