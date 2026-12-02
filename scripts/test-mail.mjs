// メール通知の Edge Function（supabase/functions/notify-reservation/index.ts）の単体テスト。
// 本物の Resend には送らない（fetch を偽物にする）: node scripts/test-mail.mjs
import { esc, handle, render } from "../supabase/functions/notify-reservation/index.ts";

let ok = 0, ng = 0;
const check = (label, pass, detail = "") => { pass ? ok++ : ng++; console.log(`${pass ? "✅" : "❌"} ${label}${detail ? `  (${detail})` : ""}`); };

const payload = { date: "2026-12-05", weekday: "土", start: "14:00", end: "15:30", room: "2階 練習室A", people: 2, name: "山田 花子", school: "○○中学校", contact: "090-1234-5678", parking: null, admin_url: "https://example.test/admin?date=2026-12-05" };
const body = (o = {}) => ({ id: 7, to: "owner@example.test", from: "十字堂 予約通知 <onboarding@resend.dev>", subject: "[テスト] 予約が入りました", payload, ...o });
const env = { WEBHOOK_SECRET: "s3cret", RESEND_API_KEY: "re_test_key" };
const req = (b, headers = { "x-webhook-secret": "s3cret" }, method = "POST") =>
  new Request("https://f.test/notify", { method, headers: { "Content-Type": "application/json", ...headers }, body: method === "POST" ? (typeof b === "string" ? b : JSON.stringify(b)) : undefined });
const fake = (status = 200, json = { id: "m1" }) => { const calls = []; const f = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify(json), { status }); }; return { f, calls }; };

console.log("--- 本文");
const r = render(payload);
check("本文に 日付・時間・部屋・人数・名前・学校名・連絡先・管理画面のリンクが入る", ["2026-12-05（土）", "14:00〜15:30", "2階 練習室A", "2人", "山田 花子", "○○中学校", "090-1234-5678", "https://example.test/admin?date=2026-12-05"].every((x) => r.text.includes(x)));
check("駐車場の台数がなければ「—」", r.text.includes("駐車場：—") && render({ ...payload, parking: 3 }).text.includes("駐車場：3台"));
check("連絡先が空なら「—」", render({ ...payload, contact: null }).text.includes("連絡先：—") && render({ ...payload, contact: "  " }).text.includes("連絡先：—"));
const evil = render({ ...payload, name: '<script>alert(1)</script>"&', contact: "<img src=x onerror=1>", school: "'; drop table" });
check("名前・連絡先・学校名に HTML が入っていても、そのまま出ない（無害化される）", !evil.html.includes("<script>") && !evil.html.includes("<img") && evil.html.includes("&lt;script&gt;") && evil.html.includes("&quot;") && evil.html.includes("&amp;"));
check("esc は null・undefined でも落ちない", esc(null) === "" && esc(undefined) === "" && esc("<") === "&lt;");

console.log("--- 呼び出しの確認");
let f = fake();
let res = await handle(req(body(), {}), env, f.f);
check("合言葉がないと 401（Resend は呼ばない）", res.status === 401 && f.calls.length === 0);
res = await handle(req(body(), { "x-webhook-secret": "wrong" }), env, f.f);
check("合言葉が違うと 401", res.status === 401 && f.calls.length === 0);
res = await handle(req(body(), { "x-webhook-secret": "s3cret" }, "GET"), env, f.f);
check("POST 以外は 405", res.status === 405);
res = await handle(req(body()), { WEBHOOK_SECRET: undefined, RESEND_API_KEY: "k" }, f.f);
check("サーバー側に合言葉の設定がないときも、誰からの呼び出しも断る（401）", res.status === 401 && f.calls.length === 0);
res = await handle(req(body()), { WEBHOOK_SECRET: "s3cret" }, f.f);
const t500 = await res.json();
check("RESEND_API_KEY がなければ 500 で、理由を返す（キーの値は含まれない）", res.status === 500 && t500.error.includes("RESEND_API_KEY") && f.calls.length === 0);
res = await handle(req("これは JSON ではない"), env, f.f);
check("本文が壊れていれば 400", res.status === 400);
res = await handle(req(body({ to: "" })), env, f.f);
check("宛先がなければ 400（Resend は呼ばない）", res.status === 400 && f.calls.length === 0);

console.log("--- 送信");
f = fake(200);
res = await handle(req(body()), env, f.f);
const c = f.calls[0];
const sent = JSON.parse(c.init.body);
check("成功：200 を返し、Resend の API に1回だけ送る", res.status === 200 && f.calls.length === 1 && c.url === "https://api.resend.com/emails");
check("Resend には、キー（Bearer）・差出人・宛先・件名・本文（text と html）・重複防止の印が付く",
  c.init.headers.Authorization === "Bearer re_test_key" && sent.from === body().from && sent.to[0] === "owner@example.test" && sent.subject === "[テスト] 予約が入りました"
  && sent.text.includes("山田 花子") && sent.html.includes("山田 花子") && c.init.headers["Idempotency-Key"] === "outbox-7");
f = fake(422, { message: "The from address is not verified. key=re_test_key" });
res = await handle(req(body()), env, f.f);
const e422 = await res.json();
check("Resend が断ったら 502 で理由を返す。DB 側で「失敗」になり、あとで再送される", res.status === 502 && e422.error.includes("422"));
const f2 = async () => { throw new Error("network down"); };
res = await handle(req(body()), env, f2);
check("Resend につながらなくても落ちずに 502 を返す", res.status === 502);
console.log("\n--- キーが外に出ない");
check("エラーの返事に、API キーそのものは含まれない（Resend の説明にキーが混ざっていても伏せる）", !JSON.stringify(e422).includes("re_test_key") && e422.error.includes("***"), e422.error);

console.log(`\n結果: ${ok} 件OK / ${ng} 件NG`);
process.exit(ng ? 1 : 0);
