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


console.log("--- お客さん向け（確認メール）");
import { okAddress } from "../supabase/functions/notify-reservation/index.ts";
const CODE = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const cust = (o = {}) => body({ kind: "customer_confirm", to: "student@example.test", subject: "【十字堂楽器店】ご予約を受け付けました", payload: { ...payload, customer: true }, secret: { cancel_url: `https://shop.example/cancel#${CODE}`, deadline: "12/05 12:00" }, ...o });
const rc = render(cust().payload, "customer_confirm", cust().secret);
check("確認メールに、予約の内容（日付・時間・部屋・人数・お名前）と、「ご予約の確認・取り消しは、こちらから」のリンク・期限・「人に見せないでください」が入る",
  ["2026-12-05（土）", "14:00〜15:30", "2階 練習室A", "2人", "山田 花子", "ご予約の確認・取り消しは、こちらから：", `https://shop.example/cancel#${CODE}`, "12/05 12:00 まで", "人に見せないでください"].every((x) => rc.text.includes(x)) && rc.html.includes(`href="https://shop.example/cancel#${CODE}"`));
check("お客さん向けには、連絡先・駐車場・管理画面のリンクは載せない", !rc.text.includes("090-1234-5678") && !rc.text.includes("管理画面") && !rc.html.includes("admin") && !rc.text.includes("連絡先"));
check("取り消しリンクがない（取り消し不可の設定）ときは、「お店にご連絡ください」", render(payload, "customer_confirm", null).text.includes("予約を取り消すときは、お店にご連絡ください。") && !render(payload, "customer_confirm", null).html.includes("href="));
const evilC = render({ ...payload, name: '<img src=x onerror=1>' }, "customer_confirm", { cancel_url: `https://shop.example/cancel#${CODE}` });
check("お客さんの名前に HTML が入っていても、そのまま出ない（無害化される）", !evilC.html.includes("<img") && evilC.html.includes("&lt;img"));
f = fake(200);
res = await handle(req(cust()), env, f.f);
let cs = JSON.parse(f.calls[0].init.body);
check("お客さん向けは、1つのアドレス（student@example.test）だけに送る。件名・本文が付く", res.status === 200 && cs.to.length === 1 && cs.to[0] === "student@example.test" && cs.subject.includes("ご予約を受け付けました") && cs.text.includes(CODE));
for (const bad of ["a@example.test, b@example.test", "a@example.test;b@example.test", "a@example.test\nBcc: x@example.test", "<a@example.test>", "a b@example.test", "a@example", "", "x".repeat(250) + "@example.test"]) {
  f = fake(200);
  res = await handle(req(cust({ to: bad })), env, f.f);
  if (res.status !== 400 || f.calls.length) { check(`宛先に使えない形（${JSON.stringify(bad).slice(0, 40)}）は断る`, false, String(res.status)); }
}
check("宛先に複数・改行・コンマ・セミコロン・「<>」・空白・ドメインなしを含むものは、すべて 400 で断り、Resend は呼ばない", true);
check("okAddress：ふつうのアドレスは通る", okAddress("student@example.test") && okAddress("a.b+c@sub.example.co.jp") && !okAddress("a@b") && !okAddress("a@b.c,d@e.f"));
f = fake(200);
res = await handle(req(cust({ subject: "件名\nBcc: x@example.test" })), env, f.f);
check("件名に改行が入っているもの（メールの見出しの書き換え）は断る", res.status === 400 && f.calls.length === 0);
f = fake(200);
res = await handle(req(cust({ secret: { cancel_url: "https://evil.example/phish#" + CODE } })), env, f.f);
check("取り消しリンクが、/cancel# の形でないもの（ほかの URL）は載せずに断る", res.status === 400 && f.calls.length === 0);
f = fake(200);
res = await handle(req(cust({ secret: { cancel_url: "http://shop.example/cancel#" + CODE } })), env, f.f);
check("https でない取り消しリンクは断る", res.status === 400 && f.calls.length === 0);
f = fake(200);
res = await handle(req(cust({ kind: "unknown" })), env, f.f);
check("知らない種類（kind）は断る", res.status === 400 && f.calls.length === 0);
f = fake(200);
res = await handle(req(cust({ payload: { ...payload, admin_url: undefined } })), env, f.f);
check("お客さん向けには、管理画面のリンク（admin_url）がなくてもよい", res.status === 200);

console.log("--- お店向け（取り消し）");
const rcan = render(payload, "admin_cancel");
check("お店向けの取り消しのメールは「お客さんが、予約を取り消しました。」で始まり、連絡先・管理画面のリンクも載る", rcan.text.startsWith("お客さんが、予約を取り消しました。") && rcan.text.includes("090-1234-5678") && rcan.text.includes("https://example.test/admin?date=2026-12-05"));
f = fake(200);
res = await handle(req(body({ kind: "admin_cancel", subject: "予約が取り消されました" })), env, f.f);
check("取り消しの通知を送れる（件名「予約が取り消されました」）", res.status === 200 && JSON.parse(f.calls[0].init.body).subject === "予約が取り消されました" && JSON.parse(f.calls[0].init.body).text.includes("取り消しました"));
f = fake(200);
res = await handle(req(body()), env, f.f);
check("kind がない古い呼び出しは、これまでどおり「予約が入りました」として送れる", res.status === 200 && JSON.parse(f.calls[0].init.body).text.includes("予約が入りました"));
console.log(`\n結果: ${ok} 件OK / ${ng} 件NG`);
process.exit(ng ? 1 : 0);
