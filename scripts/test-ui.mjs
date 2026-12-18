// 画面の動作テスト（ドラッグ選択・時刻リストの絞り込み）。サンプルデータを使い、DB には触れない
//   npm run dev を起動した状態で: node scripts/test-ui.mjs [URL]
import { chromium, devices } from "playwright";
import { openAdmin, SHOP, mockPhotos, mockMail, OB, RESERVATIONS, R } from "./mock-admin.mjs";
import { LINE_ADD_URL, lineHref, perPerson } from "../lib/shop.ts";
import { bandsOf as bandsCalc } from "../lib/bands.ts";
import { zen } from "../lib/zen.ts";
import { rangeText } from "../lib/scope.ts";
import { fold, matchesAll } from "../lib/fold.ts";

const url = process.argv[2] ?? "http://localhost:3000";
const DAY = "2026-11-27";
const NOW = `${DAY}T09:00:00+09:00`; // 開店前に固定（過ぎた枠がない状態でテスト）
const ROOMS = [
  { id: 1, name: "2階 練習室A", color: "#4f7a87", capacity: 5, description: null, sort_order: 1, instruments: "ドラムセット" },
  { id: 2, name: "2階 練習室B", color: "#8a6474", capacity: 3, description: null, sort_order: 2, instruments: "電子ピアノ" },
];
const t = (hm) => `${DAY}T${hm}:00+09:00`;
// 部屋A: 11:00-12:30 と 17:15-18:45 が予約済 ／ 部屋B: 13:00-16:00
const SLOTS = [
  { room_id: 1, start_at: t("11:00"), end_at: t("12:30") },
  { room_id: 1, start_at: t("17:15"), end_at: t("18:45") },
  { room_id: 2, start_at: t("13:00"), end_at: t("16:00") },
  { room_id: 2, start_at: t("10:00"), end_at: t("11:00"), is_maint: true },  // メンテナンス
];
// 予約不可枠: 全部屋 20:00-21:00「店の都合」、営業時間は既定（10:00-21:00）
const CLOSURES = [{ id: 1, room_id: null, start_at: t("20:00"), end_at: t("21:00"), reason: "店の都合" }];

let ok = 0, ng = 0;
const check = (label, pass, detail = "") => { pass ? ok++ : ng++; console.log(`${pass ? "✅" : "❌"} ${label}${detail ? `  (${detail})` : ""}`); };
const hm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
const M = (s) => { const [a, b] = s.split(":").map(Number); return a * 60 + b; };

const browser = await chromium.launch();
// 定期レッスンの前後の余白（部屋B 19:30〜20:00）と、駐車場が利用できない時間帯（18:30〜19:30）。DB の public_lesson_info の返り値と同じ形
const LESSON_INFO = [
  { kind: "buffer", room_id: 2, start_at: t("19:30"), end_at: t("20:00") },
  { kind: "parking_busy", room_id: null, start_at: t("18:30"), end_at: t("19:30") },
];
const BUSY_MSG = "駐車場は混雑している可能性が高いため利用できません。";
const LINE_MSG = "駐車場は定期レッスンが優先となりますので事前にLINEでお問い合わせください。";

/** 一般の料金（税込）：有料の設定なら 1時間 1,000円＋税。PRICE_ON=false で「無料の設定」（null が返る） */
let PRICE_ON = true;
const CODE = "0123456789abcdef".repeat(4);   // 取り消しコード（テスト用）
let NOTICES = [];   // お知らせ（null は読み込み失敗）
let CANCEL_ON = true, CUSTOMER_MAIL = false, CANCEL_MIN = 120;   // CANCEL_MIN：取り消せる期限（利用開始の何分前まで。-1＝取り消し不可）
async function open(ctxOpts, path = "/", now = NOW, info = LESSON_INFO, before = null) {
  const ctx = await browser.newContext({ ...ctxOpts, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(now));
  await page.route(/\/rest\/v1\/rpc\/public_quote/, (r) => {
    const b = r.request().postDataJSON();
    const h = (Date.parse(b.p_end_at) - Date.parse(b.p_start_at)) / 3600e3;
    const net = Math.round((1000 + 100 * ((b.p_people ?? 1) - 1)) * h);   // 2人目から +100円/時
    r.fulfill({ json: PRICE_ON ? net + Math.round(net * 0.1) : null });
  });
  // 予約の作成（create_reservation_v2）：取り消しコード（CODE）つきで返す。CANCEL_ON=false は「取り消し不可」の設定
  await page.route(/\/rest\/v1\/rpc\/create_reservation/, (r) => {
    const b = r.request().postDataJSON();
    const ok = CANCEL_ON && CANCEL_MIN !== -1;   // 取り消し不可（-1）のときは、サーバーはコードを返さない
    r.fulfill({ json: [{ new_id: 123, cancel_code: ok ? CODE : null, cancel_allowed: ok, cancel_deadline: ok ? new Date(Date.parse(b.p_start_at) - Math.max(0, CANCEL_MIN) * 60e3).toISOString() : null }] });
  });
  await page.route(/\/rest\/v1\/rpc\/public_config/, (r) => r.fulfill({ json: { customer_mail: CUSTOMER_MAIL, cancel_enabled: CANCEL_MIN !== -1, cancel_deadline_min: CANCEL_MIN } }));
  await page.route(/\/rest\/v1\/rpc\/public_lesson_info/, (r) => info === null
    ? r.fulfill({ status: 404, json: { code: "PGRST202", message: "Could not find the function" } }) : r.fulfill({ json: info }));
  await page.route(/\/rest\/v1\/notices/, (r) => NOTICES === null ? r.fulfill({ status: 500, json: { code: "XX000", message: "boom" } }) : r.fulfill({ json: NOTICES }));
  await page.route(/\/rest\/v1\/rooms/, (r) => r.fulfill({ json: ROOMS }));
  await page.route(/\/rest\/v1\/booked_slots/, (r) => r.fulfill({ json: SLOTS }));
  await page.route(/\/rest\/v1\/closures/, (r) => r.fulfill({ json: CLOSURES }));
  await page.route(/\/rest\/v1\/business_hours/, (r) => r.fulfill({ json: [] }));
  await mockPhotos(page);   // 既定は写真なし
  if (before) before(page);
  await page.goto(url + path, { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  return { ctx, page };
}
const sheetTimes = async (page) => ({
  start: hm(Number(await page.getByLabel("開始時刻").inputValue())),
  end: hm(Number(await page.getByLabel("終了時刻").inputValue())),
});
const enabledOptions = async (page, label) =>
  (await page.getByLabel(label).locator("option:not([disabled])").evaluateAll((os) => os.map((o) => Number(o.value))))
    .map(hm).join(",");
const closeSheet = async (page) => { await page.keyboard.press("Escape"); await page.waitForTimeout(350); };

// ───────── 一般の予約画面（管理画面と同じ横向きの予約表） ─────────
// 営業時間は既定 10:00〜21:00 なので、予約表は 10:00 から始まる
const PUB_OPEN = 10 * 60, TPX = 20 / 15;
/** 予約表の部屋 room の行で、時刻 time の枠の中ほどの画面座標（必要なら横スクロールして表示する） */
async function pubPoint(page, room, time, open = PUB_OPEN) {
  const track = page.locator(`[data-track="${room}"]`);
  await track.evaluate((el, x) => { el.closest("[data-timeline]").scrollLeft = Math.max(0, x - 140); }, (M(time) - open) * TPX);
  const b = await track.boundingBox();
  return { x: b.x + (M(time) - open) * TPX + 7, y: b.y + b.height / 2 };
}
{
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  console.log("--- 一般の画面（PC）：表示");
  check("部屋が縦に並ぶ（2部屋）", await page.locator("[data-track]").count() === 2);
  check("部屋名と常設楽器を表示", ((await page.locator('[data-room="1"]').textContent()) ?? "").includes("練習室Aドラムセット"));
  const items = await page.locator("[data-item]").allTextContents();
  const bandsOf = (room) => page.locator(`[data-track="${room}"] [data-band]`).evaluateAll((els) => els.map((e) => `${e.dataset.band}:${e.dataset.bandStart}-${e.dataset.bandEnd}`).join(" "));
  const H = (a, b, k) => `${k}:${M(a)}-${M(b)}`;
  check("○△×の帯：部屋A（空き○・予約済×・駐車場なし△・予約不可×）", await bandsOf(1) === [H("10:00", "11:00", "free"), H("11:00", "12:30", "x"), H("12:30", "17:15", "free"), H("17:15", "18:45", "x"), H("18:45", "19:30", "warn"), H("19:30", "20:00", "free"), H("20:00", "21:00", "x")].join(" "), await bandsOf(1));
  check("○△×の帯：部屋B（メンテナンス・定期レッスンの前後の余白・予約不可は、まとめて×。駐車場なしは△）", await bandsOf(2) === [H("10:00", "11:00", "x"), H("11:00", "13:00", "free"), H("13:00", "16:00", "x"), H("16:00", "18:30", "free"), H("18:30", "19:30", "warn"), H("19:30", "21:00", "x")].join(" "), await bandsOf(2));
  const marks = await page.locator("[data-track] [data-mark]").evaluateAll((els) => els.map((e) => ({ k: e.dataset.mark, band: e.parentElement.dataset.band, svg: !!e.querySelector("svg"), sw: e.querySelector("svg")?.getAttribute("stroke-width") })));
  check("記号は、連続した帯ごとに1つだけ（帯の数と同じ）。SVG で、帯の種類と記号が合っている（○△は線の太さ2.6、×は2）", marks.length === await page.locator("[data-track] [data-band]").count() && marks.every((m) => m.svg && m.k === m.band && m.sw === (m.k === "x" ? "2" : "2.6")), JSON.stringify(marks).slice(0, 140));
  const look = await page.locator('[data-track="1"] [data-band]').evaluateAll((els) => els.map((e) => ({ k: e.dataset.band, bg: getComputedStyle(e).backgroundColor, r: getComputedStyle(e).borderTopLeftRadius, h: e.getBoundingClientRect().height, fg: getComputedStyle(e).color })));
  const rowH = await page.locator('[data-track="1"]').evaluate((e) => e.getBoundingClientRect().height);
  check("帯は、行の中に浮いた角丸（10px）。行の上下に余白がある", look.every((x) => x.r === "10px" && x.h < rowH - 8), JSON.stringify(look[0]));
  const gaps = await page.locator('[data-track="1"] [data-band]').evaluateAll((els) => els.slice(1).map((e, i) => e.getBoundingClientRect().left - els[i].getBoundingClientRect().right));
  check("帯どうしの間に余白（2px）がある", gaps.length > 0 && gaps.every((g) => g >= 1.5), JSON.stringify(gaps));
  check("色：空きは濃い緑・駐車場なしは黄色・予約不可は薄いグレー（空きが一番濃い）", (() => { const f = look.find((x) => x.k === "free"), w = look.find((x) => x.k === "warn"), x = look.find((x) => x.k === "x"); return f?.bg === "rgb(31, 163, 92)" && w?.bg === "rgb(246, 196, 69)" && x?.bg === "rgb(239, 239, 239)" && f.fg === "rgb(255, 255, 255)"; })(), JSON.stringify(look.map((x) => x.bg)));
  const text = (await page.locator("[data-timeline]").textContent()) ?? "";
  check("×の帯には、名前・時間・理由の文字を出さない（予約済・メンテナンス・店の都合・受付終了などの文字がない）", !/予約済|メンテナンス|店の都合|受付終了|予約不可/.test(text.replace(/[○△×]/g, "")), text.slice(0, 80));
  check("予約済のブロック（[data-item]）は出さない", await page.locator("[data-item]").count() === 0);
  check("帯は色だけでなく記号つき（role=img・名前つき）", await page.locator('[data-band="x"]').first().getAttribute("role") === "img");
  check("帯の中に縦線はない。時間の目盛りは、1時間ごと（80px）のごく薄い線だけ（15分の線はなし）", (await page.locator('[data-track="1"]').evaluate((el) => getComputedStyle(el).backgroundSize)) === "80px 100%");
  check("1時間の幅は80px（変えていない）", Math.round(await page.locator('[data-track="1"]').evaluate((el) => el.getBoundingClientRect().width)) === (21 - 10) * 80);
  check("凡例が上に1行：「○ 空き　△ 部屋は空き・駐車場なし　× 予約不可」", ((await page.getByTestId("legend").textContent()) ?? "").replace(/\s/g, "") === "○空き△部屋は空き・駐車場なし×予約不可");

  console.log("--- 一般の画面（PC）：ドラッグで範囲選択");
  async function drag(room, from, to) {
    const a = await pubPoint(page, room, from);
    const b = { x: a.x + (M(to) - M(from)) * TPX, y: a.y };
    await page.mouse.move(a.x, a.y); await page.mouse.down();
    for (let i = 1; i <= 8; i++) { await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y); await page.waitForTimeout(16); }
    const pv = await page.getByTestId("tl-preview").textContent().catch(() => null);
    await page.mouse.up();
    await page.waitForTimeout(400);
    return { pv, s: await sheetTimes(page).catch(() => null) };
  }
  const show = (d) => (d.s ? `${d.s.start}〜${d.s.end}` : "フォームが開かない");
  let d = await drag(1, "13:00", "14:45");
  check("13:00 から 14:45 の枠までなぞる → 13:00〜15:00", d.s?.start === "13:00" && d.s?.end === "15:00", show(d));
  check("ドラッグ中にプレビューが出る", !!d.pv?.includes("13:00-15:00"), d.pv ?? "なし");
  await closeSheet(page);
  d = await drag(1, "16:00", "18:30");
  check("次の予約(17:15)にかかる 16:00→18:30 は 17:15 で止まる", d.s?.start === "16:00" && d.s?.end === "17:15", show(d));
  await closeSheet(page);
  d = await drag(1, "12:30", "16:45");
  check("3時間を超える 12:30→16:45 は 12:30〜15:30 に縮む", d.s?.start === "12:30" && d.s?.end === "15:30", show(d));
  await closeSheet(page);
  d = await drag(1, "16:00", "11:30");
  check("左向き 16:00→11:30 は 予約(〜12:30)と3時間制限で 13:15〜16:15", d.s?.start === "13:15" && d.s?.end === "16:15", show(d));
  await closeSheet(page);
  d = await drag(2, "16:15", "20:45");
  check("予約不可枠(20:00〜)にかかる 16:15→20:45 は 16:15〜19:15（3時間）", d.s?.start === "16:15" && d.s?.end === "19:15", show(d));
  await closeSheet(page);
  d = await drag(1, "16:45", "16:45");
  check("押して動かさずに離す（=クリック）→ 1時間取れないので 16:45〜17:15 に縮む", d.s?.start === "16:45" && d.s?.end === "17:15", show(d));
  await closeSheet(page);

  let p = await pubPoint(page, 1, "12:45");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  let s = await sheetTimes(page);
  check("クリックだけなら1時間 12:45〜13:45", s.start === "12:45" && s.end === "13:45", `${s.start}〜${s.end}`);

  console.log("--- 一般の画面（PC）：時刻リストの絞り込み");
  check("開始リスト：予約済(11:00〜12:15)と30分取れない10:45・19:45は選べない",
    !(await enabledOptions(page, "開始時刻")).split(",").some((x) => ["10:45", "11:00", "11:30", "12:15", "17:15", "18:30", "19:45", "20:00"].includes(x)));
  await page.getByLabel("開始時刻").selectOption(String(M("13:00")));
  await page.waitForTimeout(150);
  s = await sheetTimes(page);
  check("開始を 13:00 に変える → 長さ1時間を保って 13:00〜14:00", s.start === "13:00" && s.end === "14:00", `${s.start}〜${s.end}`);
  let ends = await enabledOptions(page, "終了時刻");
  check("終了リストは 13:30〜16:00（30分後〜3時間後）だけ選べる", ends === "13:30,13:45,14:00,14:15,14:30,14:45,15:00,15:15,15:30,15:45,16:00", ends);
  await page.waitForTimeout(400);
  check("料金（税込）を表示：1時間 ¥1,100", ((await page.getByTestId("public-price").textContent().catch(() => "")) ?? "").includes("¥1,100"));
  await page.getByLabel("終了時刻").selectOption(String(M("14:30")));
  await page.waitForTimeout(400);
  check("時間を変えると料金も変わる：1時間30分 ¥1,650", ((await page.getByTestId("public-price").textContent().catch(() => "")) ?? "").includes("¥1,650"));
  const peopleOpts = await page.getByRole("dialog").getByLabel("人数").locator("option").allTextContents();
  check("人数は 1人〜定員（5人）から選べる", peopleOpts.join(",") === "1人,2人,3人,4人,5人", peopleOpts.join(","));
  await page.getByRole("dialog").getByLabel("人数").selectOption("3");
  await page.waitForTimeout(400);
  check("人数を変えると料金も変わる：3人 1時間30分 = (1000+200)×1.5+税 ¥1,980", ((await page.getByTestId("public-price").textContent().catch(() => "")) ?? "").includes("¥1,980"));
  await page.getByRole("dialog").getByLabel("人数").selectOption("1");
  await page.getByLabel("終了時刻").selectOption(String(M("16:00")));
  await page.getByLabel("開始時刻").selectOption(String(M("16:30")));
  await page.waitForTimeout(150);
  s = await sheetTimes(page);
  ends = await enabledOptions(page, "終了時刻");
  check("開始を 16:30 に変える → 終了は次の予約の直前 17:15 に自動で縮む", s.end === "17:15", `${s.start}〜${s.end}`);
  check("終了リストは 17:00, 17:15 だけ選べる", ends === "17:00,17:15", ends);
  check("選べない終了時刻(18:00)は disabled（グレー）", await page.getByLabel("終了時刻").locator(`option[value="${M("18:00")}"]`).getAttribute("disabled") !== null);
  await page.getByRole("button", { name: "開始を15分遅く" }).click();
  s = await sheetTimes(page);
  check("＋ で開始 16:45、終了は 17:15 のまま（30分）", s.start === "16:45" && s.end === "17:15", `${s.start}〜${s.end}`);
  check("さらに ＋ は押せない（30分取れない）", await page.getByRole("button", { name: "開始を15分遅く" }).isDisabled());
  check("フォームに区分・料金の選択はない（名前・連絡先・学校名・覚えるチェックだけ。人数・時間は選択）",
    await page.getByRole("dialog").locator("input").count() === 4 && await page.getByRole("dialog").getByText("区分").count() === 0);
  await closeSheet(page);

  p = await pubPoint(page, 1, "20:15");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  check("予約不可枠(20:00〜21:00)は押してもフォームが開かない", await page.locator('[role="dialog"]').count() === 0);
  p = await pubPoint(page, 2, "10:15");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  check("メンテナンスの時間は押してもフォームが開かない", await page.locator('[role="dialog"]').count() === 0);

  console.log("--- 一般の画面（PC）：日付の移動");
  check("今日より前の日には戻れない", await page.getByRole("button", { name: "前の日" }).isDisabled());
  await page.getByRole("button", { name: "次の日" }).click();
  await page.waitForTimeout(400);
  check("「次の日」で 11月28日(土)", await page.getByLabel("日付").inputValue() === "2026-11-28" && await page.getByText("11月28日(土)").count() === 1);
  await page.getByLabel("日付").fill("2026-12-03");
  await page.waitForTimeout(400);
  check("日付を選んで移動できる", await page.getByText("12月3日(木)").count() === 1);
  await page.getByRole("button", { name: "今日", exact: true }).click();
  await page.waitForTimeout(400);
  check("「今日」で戻る", await page.getByLabel("日付").inputValue() === DAY);
  await ctx.close();
}
{
  // 定期レッスンの前後の余白（グレーで選べない）と、駐車場の案内
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  console.log("--- 一般の画面：定期レッスンの前後の余白・駐車場の案内");
  const notice = (await page.getByTestId("parking-notice").textContent().catch(() => "")) ?? "";
  check("△の説明は凡例に入り、下に1行だけ「△の時間は、車で来る場合は事前にLINEで相談してください」が出る（赤い帯・長い注意文は出ない）", notice === "△の時間は、車で来る場合は事前にLINEで相談してください" && await page.getByText(BUSY_MSG).count() === 0 && await page.getByText(LINE_MSG).count() === 0, notice);
  let p = await pubPoint(page, 2, "19:40");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  check("定期レッスンの前後の余白（19:30〜20:00）は押してもフォームが開かない", await page.locator('[role="dialog"]').count() === 0);
  const a = await pubPoint(page, 2, "19:15");
  const b = { x: a.x + (M("20:45") - M("19:15")) * TPX, y: a.y };
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  for (let i = 1; i <= 8; i++) { await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y); await page.waitForTimeout(16); }
  await page.mouse.up();
  await page.waitForTimeout(400);
  let s = await sheetTimes(page).catch(() => null);
  check("余白にかかるなぞり 19:15→20:45 は、余白の手前（19:30）で止まる → 19:00〜19:30", s?.start === "19:00" && s?.end === "19:30", s ? `${s.start}〜${s.end}` : "フォームが開かない");
  check("その時間は駐車場の利用できない時間帯にかかるので、フォームに「利用できません」と出る",
    ((await page.getByTestId("parking-msg").textContent().catch(() => "")) ?? "") === BUSY_MSG);
  await closeSheet(page);
  p = await pubPoint(page, 1, "12:45");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  check("かからない時間（12:45〜）のフォームには「LINEでお問い合わせください」と出る", ((await page.getByTestId("parking-msg").textContent().catch(() => "")) ?? "") === LINE_MSG);
  await page.getByLabel("開始時刻").selectOption(String(M("19:00")));
  await page.waitForTimeout(150);
  check("時間を 19:00 に変えると、案内も「利用できません」に切り替わる", ((await page.getByTestId("parking-msg").textContent().catch(() => "")) ?? "") === BUSY_MSG);
  check("フォームに駐車場を選ぶ欄はない（名前・学校名・人数・時間だけ）", await page.getByRole("dialog").getByText("駐車場").count() === 1);
  await closeSheet(page);
  await ctx.close();
}
{
  // 余白・駐車場の情報が読めないとき（migration 015 の前など）：何も出さず、今までどおり予約できる
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } }, "/", NOW, null);
  console.log("--- 一般の画面：余白・駐車場の情報が読めないとき");
  check("駐車場の案内は出ない", await page.getByTestId("parking-notice").count() === 0);
  const p = await pubPoint(page, 2, "19:40");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  const s = await sheetTimes(page).catch(() => null);
  check("余白もないので、今までどおり選べる（19:30〜20:00）", s?.start === "19:30" && s?.end === "20:00", s ? `${s.start}〜${s.end}` : "フォームが開かない");
  check("フォームにも駐車場の案内は出ない", await page.getByTestId("parking-msg").count() === 0);
  await ctx.close();
}
{
  // 流入元（?from=）の記録
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } }, "/?from=%E2%97%8B%E2%97%8B%E4%B8%AD");
  console.log("--- 一般の画面：流入元（?from=）");
  const req = page.waitForRequest((r) => /rpc\/create_reservation/.test(r.url()));
  const p = await pubPoint(page, 1, "13:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  await page.getByRole("dialog").getByPlaceholder("十字 太郎").fill("テスト 花子");
  await page.getByRole("dialog").getByLabel("人数").selectOption("2");
  await page.getByRole("dialog").getByRole("button", { name: /で予約する/ }).click();
  const body = (await req).postDataJSON();
  check("?from=○○中 で開くと、予約に流入元「○○中」と人数が付く", body.p_source === "○○中" && body.p_name === "テスト 花子" && body.p_people === 2
    && body.p_start_at === t("13:00") && body.p_end_at === t("14:00"), JSON.stringify(body));
  await page.waitForTimeout(400);
  const doneText = (await page.getByRole("dialog").textContent()) ?? "";
  check("完了画面に人数と料金（税込）が出る：2人 1時間 ¥1,210", doneText.includes("人数2人") && doneText.includes("料金¥1,210（税込）"), doneText.slice(0, 80));
  const bird = page.getByTestId("done-bird");
  const bs = await bird.evaluate((el) => { const c = getComputedStyle(el); return { name: c.animationName, dur: c.animationDuration, ev: c.pointerEvents, ok: el.complete && el.naturalWidth > 0 }; });
  check("完了画面に、鳥が飛び立つ1秒のアニメーションがある（bird-fly・1s）。鳥はクリックの邪魔をしない", bs.name === "bird-fly" && bs.dur === "1s" && bs.ev === "none", JSON.stringify(bs));
  check("鳥の画像は読み込まれ、予約内容の表（日付・時間など）に重ならない", bs.ok && await (async () => {
    const a = await bird.boundingBox(), b = await page.getByRole("dialog").locator("dl").boundingBox();
    return !!a && !!b && (a.y + a.height <= b.y + 1 || a.y >= b.y + b.height || a.x + a.width <= b.x || a.x >= b.x + b.width);
  })());
  await ctx.close();
}
{
  // スマホ：今の時刻（15:20）付近へ自動スクロール・部屋名の列は固定・タップで予約
  PRICE_ON = false;
  const { ctx, page } = await open({ ...devices["iPhone 13"], defaultBrowserType: undefined }, "/", `${DAY}T15:20:00+09:00`);
  console.log("--- 一般の画面（スマホ）");
  const box = page.locator("[data-timeline]");
  const sl = await box.evaluate((el) => el.scrollLeft);
  check("開くと今の時刻付近まで自動で横スクロール", sl > 300, `scrollLeft ${sl}`);
  const nowLine = await page.locator('[data-track="1"] .bg-red-600').boundingBox();
  check("現在時刻の線が画面内に見えている", !!nowLine && nowLine.x > 0 && nowLine.x < 390, nowLine ? `x=${Math.round(nowLine.x)}` : "なし");
  const label = await page.locator('[data-room="1"] > div').first().boundingBox();
  check("横スクロールしても部屋名の列は左に固定", !!label && Math.abs(label.x) < 2, label ? `x=${label.x}` : "なし");

  let p = await pubPoint(page, 1, "14:00");
  await page.touchscreen.tap(p.x, p.y);
  await page.waitForTimeout(500);
  check("過ぎた時間(14:00)はタップしても開かない", await page.locator('[role="dialog"]').count() === 0);
  p = await pubPoint(page, 1, "15:30");
  await page.touchscreen.tap(p.x, p.y);
  await page.waitForTimeout(600);
  const s = await sheetTimes(page).catch(() => null);
  check("タップ → 15:30〜16:30（1時間）でフォームが開く", s?.start === "15:30" && s?.end === "16:30", s ? `${s.start}〜${s.end}` : "フォームが開かない");
  check("無料の設定（料金が返らない）ときは料金を出さない", await page.getByTestId("public-price").count() === 0);
  await closeSheet(page);

  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pt) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: pt.x, y: pt.y }] });
  const q = await pubPoint(page, 1, "18:00");
  const b0 = await box.evaluate((el) => el.scrollLeft);
  await touch("touchStart", q);
  for (let i = 1; i <= 8; i++) { await touch("touchMove", { x: q.x - i * 25, y: q.y }); await page.waitForTimeout(16); }
  await touch("touchEnd");
  await page.waitForTimeout(500);
  const after = await box.evaluate((el) => el.scrollLeft);
  check("横になぞると予約表がスクロールし、フォームは開かない", await page.locator('[role="dialog"]').count() === 0 && after > b0, `scroll ${b0}→${after}`);
  await ctx.close();
  PRICE_ON = true;
}

// ───────── 管理画面：横向きの予約表 ─────────
const ADMIN_OPEN = 9 * 60, PX = 20 / 15;
/** 部屋 room の予約表の行で、時刻 time の枠の中ほどの画面座標（必要なら横スクロールして表示する） */
async function trackPoint(page, room, time) {
  const track = page.locator(`[data-track="${room}"]`);
  await track.evaluate((el, x) => { el.closest("[data-timeline]").scrollLeft = Math.max(0, x - 140); }, (M(time) - ADMIN_OPEN) * PX);
  const b = await track.boundingBox();
  return { x: b.x + (M(time) - ADMIN_OPEN) * PX + 7, y: b.y + b.height / 2 };
}
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面（PC）：予約表");

  check("部屋が縦に並ぶ（5部屋）", await page.locator("[data-track]").count() === 5);
  check("仮予約は「仮」と表示", (await page.locator('[data-item="1"]').textContent())?.includes("仮"));
  check("レッスンに講師名が出る", (await page.locator('[data-item="4"]').textContent())?.includes("高山先生"));
  check("キャンセルは予約表に出ない（下の一覧に出る）",
    await page.locator('[data-item="8"]').count() === 0 && await page.getByText(/この日のキャンセル済み/).count() === 1);

  const p = await trackPoint(page, 1, "13:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  const s = await sheetTimes(page).catch(() => null);
  check("空きをクリック → 13:00〜14:00 で新規予約", s?.start === "13:00" && s?.end === "14:00", s ? `${s.start}〜${s.end}` : "フォームが開かない");
  await page.getByLabel("開始時刻").selectOption(String(M("16:30")));
  await page.waitForTimeout(200);
  check("ほかの予約に重なる時間を選ぶと「重複」と出る", await page.getByText(/重複：17:15〜18:45 佐藤 花子/).count() === 1);
  await closeSheet(page);

  async function drag(room, from, to) {
    const a = await trackPoint(page, room, from);
    const b = { x: a.x + (M(to) - M(from)) * PX, y: a.y };
    await page.mouse.move(a.x, a.y); await page.mouse.down();
    for (let i = 1; i <= 8; i++) { await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y); await page.waitForTimeout(16); }
    const pv = await page.getByTestId("tl-preview").textContent().catch(() => null);
    await page.mouse.up();
    await page.waitForTimeout(400);
    return { pv, s: await sheetTimes(page).catch(() => null) };
  }
  const show = (d) => (d.s ? `${d.s.start}〜${d.s.end}` : "なし");
  let d = await drag(1, "13:00", "15:30");
  check("ドラッグ 13:00→15:30 → 13:00〜15:45", d.s?.start === "13:00" && d.s?.end === "15:45", show(d));
  check("ドラッグ中にプレビューが出る", !!d.pv?.includes("13:00-15:45"), d.pv ?? "なし");
  await closeSheet(page);
  d = await drag(1, "14:00", "19:00");
  check("次の予約(17:15〜)にかかる手前で止まる → 14:00〜17:15", d.s?.start === "14:00" && d.s?.end === "17:15", show(d));
  await closeSheet(page);
  d = await drag(1, "13:00", "10:00");
  check("左へのドラッグは前の予約(〜12:30)で止まる → 12:30〜13:15", d.s?.start === "12:30" && d.s?.end === "13:15", show(d));
  await closeSheet(page);
  d = await drag(2, "17:00", "20:30");
  check("予約不可枠(20:00〜)の手前で止まる → 17:00〜20:00", d.s?.start === "17:00" && d.s?.end === "20:00", show(d));
  await closeSheet(page);
  d = await drag(2, "9:00", "10:30");
  check("営業時間外(9:00〜)も管理者は選べる → 9:00〜10:45", d.s?.start === "9:00" && d.s?.end === "10:45", show(d));
  check("営業時間外は注意が出る", await page.getByText(/営業時間（10:00〜21:00）の外です/).count() === 1);
  await closeSheet(page);

  await page.locator('[data-item="4"]').click();
  await page.waitForTimeout(400);
  const dlg = page.getByRole("dialog");
  check("予約を押すと編集フォームが開き、内容が入っている",
    await dlg.getByText("予約の編集").count() >= 1 && await dlg.getByLabel("利用者名・団体名（必須）").inputValue() === "生徒 12");
  check("区分・講師・コースが入っている", await dlg.getByLabel("予約区分").inputValue() === "lesson"
    && await dlg.getByLabel("講師").inputValue() === "高山" && await dlg.getByLabel("コース").inputValue() === "ピアノ初級");
  await closeSheet(page);

  const q = await trackPoint(page, 3, "19:00");
  await page.mouse.click(q.x, q.y);
  await page.waitForTimeout(400);
  check("新規は区分「通常レッスン」・支払「無料」が初期値",
    await dlg.getByLabel("予約区分").inputValue() === "lesson" && await dlg.getByLabel("支払状況").inputValue() === "free");
  await dlg.getByLabel("予約区分").selectOption("rental");
  check("区分を一般貸出にすると支払は「未払い」に", await dlg.getByLabel("支払状況").inputValue() === "unpaid");
  check("受付担当の初期値はログイン中の管理者", await dlg.getByLabel("受付担当").inputValue() === "admin");
  await closeSheet(page);
  await ctx.close();
}
{
  const ctx = await browser.newContext({ ...devices["iPhone 13"], defaultBrowserType: undefined, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面（スマホ）：予約表");
  const p = await trackPoint(page, 1, "14:00");
  await page.touchscreen.tap(p.x, p.y);
  await page.waitForTimeout(500);
  const s = await sheetTimes(page).catch(() => null);
  check("タップ → 14:00〜15:00 で新規予約", s?.start === "14:00" && s?.end === "15:00", s ? `${s.start}〜${s.end}` : "フォームが開かない");
  await closeSheet(page);

  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pt) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: pt.x, y: pt.y }] });
  const box = page.locator("[data-timeline]");
  const q = await trackPoint(page, 1, "15:00");
  const b0 = await box.evaluate((el) => el.scrollLeft);
  await touch("touchStart", q);
  for (let i = 1; i <= 8; i++) { await touch("touchMove", { x: q.x - i * 25, y: q.y }); await page.waitForTimeout(16); }
  await touch("touchEnd");
  await page.waitForTimeout(500);
  const after = await box.evaluate((el) => el.scrollLeft);
  check("横になぞると予約表がスクロールし、新規予約は開かない", await page.locator('[role="dialog"]').count() === 0 && after > b0, `scroll ${b0}→${after}`);
  await ctx.close();
}

// ───────── 管理画面：料金・定期レッスン・空き教室検索（フェーズ②） ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  const dlg = page.getByRole("dialog");
  const priceText = async () => { await page.waitForTimeout(450); return (await page.getByTestId("price").textContent().catch(() => "")) ?? ""; };
  const openNew = async (room, time) => { const p = await trackPoint(page, room, time); await page.mouse.click(p.x, p.y); await page.waitForTimeout(400); };

  console.log("--- 管理画面：料金（DB の関数で計算した値を表示）");
  await openNew(3, "19:00");
  check("レッスンは料金 0円", (await priceText()).includes("税込 ¥0"), await priceText());
  await dlg.getByLabel("予約区分").selectOption("rental");
  await dlg.getByLabel("人数").fill("2");
  await dlg.getByLabel("終了時刻").selectOption(String(M("20:30")));
  await page.waitForTimeout(700);   // 料金の再計算を待つ
  check("一般教室 2人 1時間30分 → 税抜 ¥1,650・税込 ¥1,815", /税抜 ¥1,650.*税込 ¥1,815/.test(await priceText()), await priceText());
  await dlg.getByLabel("割引（円・税抜）").fill("150");
  check("割引 150円 → 税込 ¥1,650", (await priceText()).includes("税込 ¥1,650"), await priceText());
  await dlg.getByLabel("料金の手動修正（税抜）").fill("1000");
  check("手動修正 1000円 → 税込 ¥1,100（割引より優先）", (await priceText()).includes("税込 ¥1,100"), await priceText());
  await closeSheet(page);

  await openNew(5, "16:00");
  await dlg.getByLabel("予約区分").selectOption("rental");
  check("ホールでは追加楽器を選べる", await dlg.getByText("ホールの追加楽器・設備").count() === 1);
  await dlg.getByRole("checkbox", { name: /グランドピアノ/ }).check();
  await dlg.getByRole("checkbox", { name: /その他打楽器/ }).check();
  check("ホール1時間＋グランドピアノ(500/時)＋打楽器(300/回) → 税抜 ¥2,300・税込 ¥2,530", /税抜 ¥2,300.*税込 ¥2,530/.test(await priceText()), await priceText());
  await closeSheet(page);
  await openNew(3, "19:00");
  check("ホール以外の部屋では追加楽器の欄は出ない", await dlg.getByText("ホールの追加楽器・設備").count() === 0);
  await closeSheet(page);

  console.log("--- 管理画面：定期レッスン");
  await openNew(3, "19:00");
  await dlg.getByLabel("利用者名・団体名（必須）").fill("生徒 7");
  check("区分が通常レッスンのときは繰り返しを選べず、「定期レッスン」タブへの案内が出る",
    await dlg.getByLabel("繰り返し", { exact: true }).count() === 0 && ((await dlg.getByTestId("lesson-repeat-note").textContent()) ?? "").includes("「定期レッスン」タブから登録してください"));
  await dlg.getByLabel("予約区分").selectOption("internal");
  check("社内利用など、レッスン以外では繰り返しを選べる（案内は消える）",
    await dlg.getByLabel("繰り返し", { exact: true }).count() === 1 && await dlg.getByTestId("lesson-repeat-note").count() === 0);
  await dlg.getByLabel("繰り返し", { exact: true }).selectOption("7");
  await dlg.getByLabel("予約区分").selectOption("lesson");
  check("区分を通常レッスンに戻すと、選んでいた繰り返しは外れる", await dlg.getByLabel("繰り返し", { exact: true }).count() === 0 && await dlg.getByRole("button", { name: "登録する日を確認" }).count() === 0);
  await dlg.getByLabel("予約区分").selectOption("event");
  await dlg.getByLabel("繰り返し", { exact: true }).selectOption("7");
  await dlg.getByLabel("繰り返しの終了日").fill("2026-12-18");
  await dlg.getByRole("button", { name: "登録する日を確認" }).click();
  await page.waitForTimeout(400);
  const plan = (await page.getByTestId("series-plan").textContent().catch(() => "")) ?? "";
  check("毎週4回のうち、登録できる2件・登録しない2件を事前に表示", plan.includes("登録できる 2件") && plan.includes("登録しない 2件"), plan.slice(0, 60));
  check("登録しない日の理由（重複・定休日）が一覧で出る", plan.includes("12月4日(金)") && plan.includes("重複：16:00〜17:00 生徒 3") && plan.includes("12月11日(金)") && plan.includes("定休日"));
  await dlg.getByRole("button", { name: "2件を登録する" }).click();
  await page.waitForTimeout(400);
  check("登録後に結果（登録2件・登録しなかった日2件）を表示", await dlg.getByText("定期レッスンを登録しました").count() === 1
    && await dlg.getByText(/登録 2件/).count() === 1 && await dlg.getByText(/登録しなかった日 2件/).count() === 1);
  await dlg.getByRole("button", { name: "閉じる" }).last().click();
  await page.waitForTimeout(400);
  await page.locator('[data-item="4"]').click();
  await page.waitForTimeout(400);
  check("定期の予約には「この定期を今日以降すべて削除」が出る", await dlg.getByRole("button", { name: "この定期を今日以降すべて削除" }).count() === 1);
  await closeSheet(page);
  await page.locator('[data-item="2"]').click();
  await page.waitForTimeout(400);
  check("定期でない予約には出ない", await dlg.getByRole("button", { name: "この定期を今日以降すべて削除" }).count() === 0);
  await closeSheet(page);

  console.log("--- 管理画面：空き教室検索");
  await page.getByRole("button", { name: "空き教室検索", exact: true }).click();
  await page.waitForTimeout(300);
  check("設備の候補は部屋の常設楽器から作られる", (await page.getByLabel("楽器・設備").locator("option").allTextContents()).join(",").includes("グランドピアノ"));
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.waitForTimeout(400);
  const list = page.getByRole("list", { name: "検索結果" });
  check("空いている部屋が料金つきで出る", await list.locator("li").count() === 4 && (await list.textContent()).includes("¥1,100"), (await list.textContent())?.slice(0, 80));
  await list.locator("li", { hasText: "L-1" }).getByRole("button", { name: "予約へ" }).click();
  await page.waitForTimeout(500);
  check("「予約へ」で予約表に移り、一般貸出の新規予約が開く", await dlg.getByText("新規予約").count() >= 1
    && await dlg.getByLabel("予約区分").inputValue() === "rental" && await dlg.getByLabel("部屋").inputValue() === "3");
  const s = await sheetTimes(page).catch(() => null);
  check("検索した時間（10:00〜11:00）が入っている", s?.start === "10:00" && s?.end === "11:00", s ? `${s.start}〜${s.end}` : "なし");
  await closeSheet(page);

  console.log("--- 管理画面：料金設定");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("button", { name: "料金・楽器", exact: true }).click();
  await page.waitForTimeout(400);
  check("料金設定と一般予約の有料／無料の切り替えが出る", await page.getByLabel("一般教室 基本料金（円/時・税抜）").inputValue() === "1000"
    && await page.getByRole("checkbox", { name: /一般の予約画面（LINE から）の予約を有料にする/ }).isChecked());
  check("ホールの追加楽器が並ぶ", await page.locator('input[value="グランドピアノ"]').count() === 1);
  await ctx.close();
}

// ───────── 管理画面：売上・ダッシュボード・レポート（フェーズ③） ─────────
// サンプル（2026年11月・営業時間は既定 10:00〜21:00 で毎日営業・5部屋）
//   有効な予約 7件（キャンセル1件は除く）：一般貸出 90分×2（税込1,650 未払い／1,650 支払済）、メンテ 60分、レッスン60・パスポート60（利用済み）・体験90・イベント120
//   分母 = 30日 × 12時間 × 5部屋 − 予約不可(20-21時×5部屋) − メンテ60分 = 107,640分、予定 510分 → 0.5%
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  const tab = async (name) => { await page.getByRole("button", { name, exact: true }).click(); await page.waitForTimeout(700); };

  console.log("--- 管理画面：ダッシュボード");
  await tab("ダッシュボード");
  const kpi = (await page.getByTestId("kpi").textContent()) ?? "";
  check("稼働率（予定）0.5%・実績 0.1%", kpi.includes("稼働率（予定）0.5%実績 0.1%"), kpi.slice(0, 40));
  check("貸出売上 ¥3,300・2件、入金済 ¥1,650・未収 ¥1,650", kpi.includes("貸出売上（税込）・2件¥3,300") && kpi.includes("¥1,650未収 ¥1,650"), kpi);
  check("利用時間 8.5h（予約 510分）", kpi.includes("8.5h"), kpi);
  check("前月・前年同月はデータなし", await page.getByText("前月 データなし　／　前年同月 データなし").count() === 1);
  const cat = (await page.getByRole("list", { name: "区分別の利用時間" }).textContent()) ?? "";
  check("区分別：一般貸出 3h（35%）・イベント 2h（24%）", cat.includes("一般貸出3h（35%）") && cat.includes("イベント・発表会2h（24%）"), cat.slice(0, 80));
  check("区分別にメンテナンスは入らない", !cat.includes("メンテナンス"));
  check("ヒートマップ：金曜11時台 = (60+30)分 ÷ (5部屋×60分×4日) = 7.5%", await page.locator('td[title="金曜 11時台：7.5%"]').count() === 1);
  check("ヒートマップ：金曜20時台は利用なし 0.0%", await page.locator('td[title="金曜 20時台：0.0%"]').count() === 1);
  const rank = (await page.getByRole("list", { name: "貸出売上ランキング" }).locator("li").first().textContent()) ?? "";
  check("売上ランキング1位は 2階 練習室A ¥3,300", rank.includes("2階 練習室A") && rank.includes("¥3,300"), rank);
  const src = (await page.getByRole("list", { name: "流入元別の予約件数" }).locator("li").first().textContent()) ?? "";
  check("流入元別：電話・店頭（管理者）5件が最多", src.includes("電話・店頭（管理者）") && src.includes("5件"), src);
  check("学校別：○○中学校 1件", ((await page.getByRole("list", { name: "学校別の予約件数" }).textContent()) ?? "").includes("○○中学校1件"));
  const room = (await page.getByRole("list", { name: "部屋別の稼働率" }).locator("li").first().textContent()) ?? "";
  check("部屋別：練習室A 予定 180分 ÷ 21,540分 = 0.8%・目標 40%", room.includes("予定 0.8%") && room.includes("目標 40%"), room);
  await page.emulateMedia({ media: "print" });
  check("印刷時はヘッダー・操作ボタンを隠す", !(await page.locator("header").isVisible()) && !(await page.getByRole("button", { name: "印刷・PDF 保存" }).isVisible()));
  await page.emulateMedia({ media: "screen" });

  console.log("--- 管理画面：売上");
  await tab("売上");
  const sumText = async () => (await page.locator("dl").first().textContent()) ?? "";
  check("一般貸出だけが並ぶ（2件・合計 ¥3,300）", await page.locator("tbody tr").count() === 2 && (await page.locator("tfoot").textContent()).includes("¥3,300"));
  check("未払いの行は強調される", await page.locator("tr[data-unpaid]").count() === 1 && (await page.locator("tr[data-unpaid]").textContent()).includes("山田 太郎"));
  await page.getByLabel("山田 太郎 の支払状況").selectOption("paid");
  await page.waitForTimeout(400);
  check("支払済にすると未収が ¥0 になる", (await sumText()).includes("未収¥0"), await sumText());
  await page.getByLabel("未払いだけ").check();
  check("「未払いだけ」で絞り込める", await page.locator("tbody tr").count() === 0);

  console.log("--- 管理画面：レポート");
  await tab("レポート");
  const rows = page.getByRole("table", { name: "教室利用予定表" }).locator("tbody tr");
  check("その日の予約が時刻順に並ぶ（キャンセルは除く 7件）", await rows.count() === 7 && (await rows.first().textContent()).startsWith("10:00〜11:30"));
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "この日の確定をすべて利用済みにする" }).click();
  await page.waitForTimeout(500);
  check("「確定」5件をまとめて利用済みにできる", await page.getByText("5件を利用済みにしました。").count() === 1);
  await ctx.close();
}

// ───────── 管理画面：設定・変更履歴（フェーズ④） ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面：設定・変更履歴");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.waitForTimeout(400);
  const subs = await page.getByRole("navigation", { name: "設定の項目" }).getByRole("button").allTextContents();
  check("設定に 教室・営業時間・臨時休業・料金・行き方の写真・通知・お知らせ・講師・定期レッスン・変更履歴・アカウント がまとまっている", subs.join(",") === "教室,営業時間・休業日,臨時休業・予約不可,料金・楽器,行き方の写真,通知・予約の制限,お知らせ,講師,定期レッスン,変更履歴,アカウント", subs.join(","));

  await page.getByRole("button", { name: "営業時間・休業日", exact: true }).click();
  await page.waitForTimeout(400);
  check("集計・予約表の時間帯は設定値（9:00〜21:00）", await page.getByLabel("集計の開始").inputValue() === "540" && await page.getByLabel("集計の終了").inputValue() === "1260");
  const req = page.waitForRequest((r) => /shop_settings/.test(r.url()) && r.method() === "PATCH");
  await page.getByLabel("集計の開始").selectOption("480");
  await page.getByRole("button", { name: "保存", exact: true }).last().click();
  const body = (await req).postDataJSON();
  check("時間帯を 8:00〜21:00 に変えて保存できる", body.analysis_open === "08:00" && body.analysis_close === "21:00", JSON.stringify(body));

  await page.getByRole("button", { name: "変更履歴", exact: true }).click();
  await page.waitForTimeout(500);
  const items = page.getByRole("list", { name: "変更履歴" }).locator(":scope > li");
  const text = async (i) => (await items.nth(i).textContent()) ?? "";
  check("新しい順に並ぶ（5件＋まとめ1行）", await items.count() === 6 && (await text(0)).includes("10:05"));
  check("予約のキャンセル：誰が・何を・前→後", (await text(0)).includes("予約　#8を変更") && (await text(0)).includes("予約状況：確定 → キャンセル") && (await text(0)).includes("admin@example.com"), await text(0));
  check("一般の予約画面からの予約は「一般の予約画面」と出る", (await text(1)).includes("一般の予約画面") && (await text(1)).includes("山田 太郎") && (await text(1)).includes("区分：一般貸出"), await text(1));
  check("料金設定の変更：消費税率 8 → 10", (await text(2)).includes("料金設定を変更") && (await text(2)).includes("消費税率(%)：8 → 10"), await text(2));
  check("営業時間の変更：日曜日の定休日 いいえ → はい", (await text(3)).includes("営業時間　日曜日を変更") && (await text(3)).includes("定休日：いいえ → はい"), await text(3));
  check("SQL Editor での変更は「SQL Editor（システム）」", (await text(4)).includes("SQL Editor（システム）") && (await text(4)).includes("部屋　L-1を追加"), await text(4));
  const grp = (await text(5)) ?? "";
  check("同じ操作の履歴（予約3件の追加）は1行にまとまる", grp.includes("予約 3件を追加") && grp.includes("山本 花") && grp.includes("3件の内容を見る") && grp.includes("12/04"), grp);
  await items.nth(5).locator("summary").click();
  await page.waitForTimeout(200);
  check("押すと3件の中身が開く", await items.nth(5).locator("ul li").count() === 3);
  await ctx.close();
}

// ───────── 管理画面：設定 → アカウント（パスワードの変更） ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  // 今のパスワードは "x"（ログインに使ったもの）。違うパスワードは Supabase と同じ 400 を返す
  const tokenBodies = [];
  await page.route(/\/auth\/v1\/token/, async (r) => {
    const b = r.request().postDataJSON();
    tokenBodies.push(b);
    if (b.password !== "x") return r.fulfill({ status: 400, json: { code: "invalid_credentials", error_code: "invalid_credentials", msg: "Invalid login credentials" } });
    const { session } = await import("./mock-admin.mjs");
    return r.fulfill({ json: session });
  });
  const puts = [];
  await page.route(/\/auth\/v1\/user/, async (r) => {
    if (r.request().method() === "PUT") puts.push(r.request().postDataJSON());
    const { session } = await import("./mock-admin.mjs");
    return r.fulfill({ json: session.user });
  });
  await page.route(/\/auth\/v1\/logout/, (r) => r.fulfill({ status: 204, body: "" }));

  console.log("--- 管理画面：アカウント（パスワードの変更）");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("button", { name: "アカウント", exact: true }).click();
  await page.waitForTimeout(300);
  check("ログイン中のメールアドレスが出る", await page.getByText("admin@example.com").count() >= 1);
  const fill = async (cur, nx, again) => {
    await page.getByLabel("今のパスワード").fill(cur);
    await page.getByLabel("新しいパスワード", { exact: true }).fill(nx);
    await page.getByLabel("新しいパスワード（確認用）").fill(again);
    await page.getByRole("button", { name: "パスワードを変更する" }).click();
    await page.waitForTimeout(400);
  };
  await fill("x", "short", "short");
  check("8文字未満は変更できない", await page.getByText("8文字以上にしてください").count() === 1 && puts.length === 0);
  await fill("x", "newpass123", "newpass124");
  check("確認用と一致しないと変更できない", await page.getByText("確認用が一致しません").count() === 1 && puts.length === 0);
  await fill("wrong", "newpass123", "newpass123");
  check("今のパスワードが違うと変更できない（updateUser は呼ばれない）", await page.getByText("今のパスワードが違います").count() === 1 && puts.length === 0);
  await fill("x", "newpass123", "newpass123");
  await page.waitForTimeout(500);
  check("今のパスワードで本人確認してから変更する", tokenBodies.at(-1)?.password === "x" && tokenBodies.at(-1)?.email === "admin@example.com");
  check("auth.updateUser に新しいパスワードだけを送る（メールアドレスや権限などは送らない）", puts.length === 1 && puts[0].password === "newpass123" && Object.keys(puts[0]).filter((k) => puts[0][k] != null).join(",") === "password", JSON.stringify(puts));
  check("変更後はログアウトして、ログイン画面に「新しいパスワードでログイン」と出る",
    await page.getByRole("heading", { name: "管理者ログイン" }).count() === 1 && await page.getByText("新しいパスワードでログインしてください").count() === 1);
  await ctx.close();
}

// ───────── 管理画面：定期レッスン（フェーズ①） ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面：定期レッスン");
  await page.getByRole("button", { name: "定期レッスン", exact: true }).click();
  await page.waitForTimeout(500);
  const dlg = page.getByRole("dialog");
  const items = page.getByRole("list", { name: "定期レッスン一覧" }).locator("li");
  const text = async (i) => (await items.nth(i).textContent()) ?? "";

  check("定期レッスンが一覧に並ぶ（継続中の4件（半角カナの名前を含む）。終了済みの「終了 花子」は初期状態では隠れている）", await items.count() === 4 && !((await page.getByRole("list", { name: "定期レッスン一覧" }).textContent()) ?? "").includes("終了 花子"));
  const tg = page.getByTestId("toggle-ended");
  check("一覧の下に「終了したレッスンを表示（1件）」がある", ((await tg.textContent()) ?? "").trim() === "終了したレッスンを表示（1件）");
  await tg.click();
  check("押すと、終了済みが薄い色で出る（5件・終了日のバッジつき）。もう一度押すと隠れる",
    await items.count() === 5 && await page.locator('li[data-ended]').count() === 1 && ((await page.locator('li[data-ended]').textContent()) ?? "").includes("終了 花子") && ((await page.locator('li[data-ended]').textContent()) ?? "").includes("終了 10/31")
    && Number(await page.locator('li[data-ended]').evaluate((el) => getComputedStyle(el).opacity)) < 0.8
    && await (async () => { await tg.click(); return (await items.count()) === 4 && ((await tg.textContent()) ?? "").includes("表示（1件）"); })());
  const t0 = await text(0);
  check("曜日・時間・部屋・講師・コース・プラン・月謝・会場費・駐車場が出る",
    ["山本 花", "毎週金曜", "16:00〜17:00", "L-1", "高山先生", "ピアノ初級", "月4回", "月謝 ¥12,000", "会場費 ¥3,000（25%）", "駐車場 2台"].every((x) => t0.includes(x)), t0);
  const t1 = await text(1);
  check("移行した定期（プラン・月謝なし）は「未設定」と出る", t1.includes("未設定") && t1.includes("プランなし"), t1);
  check("仮押さえを延ばせなかった日があれば知らせる", await page.getByText(/仮押さえを延ばせなかった日が 1件/).count() === 1);

  console.log("--- 管理画面：定期レッスンの登録（会場費の連動・1年分の確認）");
  await page.getByRole("button", { name: "定期レッスンを登録", exact: true }).click();
  await page.waitForTimeout(400);
  const checkBtn = dlg.getByRole("button", { name: "1年分を確認" });
  await checkBtn.click();
  check("生徒名がないと進めない", await dlg.getByText("生徒名を入力してください。").count() === 1);
  await dlg.getByLabel("生徒名（必須）").fill("テスト 生徒");
  check("講師はリストから選ぶ（停止中の「扇」は出ない）", (await dlg.getByLabel("講師", { exact: true }).locator("option").allTextContents()).join(",") === "（選ばない）,高山,三吉,戸嶋");
  await dlg.getByLabel("講師", { exact: true }).selectOption("三吉");
  await checkBtn.click();
  check("プランは任意：選ばなくても進める（プランのエラーは出ない。次に会場費が必要）", await dlg.getByText("プラン（月2回・3回・4回）を選んでください。").count() === 0 && await dlg.getByText("会場費（%か金額）を入力してください。").count() === 1 && ((await dlg.textContent()) ?? "").includes("決めなくてもかまいません（任意）"));
  await dlg.getByLabel("プラン").selectOption("3");
  await checkBtn.click();
  check("会場費がないと進めない（月謝は未入力でもよい）", await dlg.getByText("会場費（%か金額）を入力してください。").count() === 1 && await dlg.getByText("月謝を入力してください。").count() === 0);
  const val = async (l) => dlg.getByLabel(l, { exact: true }).inputValue();
  // 月謝は未入力のまま、会場費（円）だけを入れる
  await dlg.getByLabel("会場費（円）").fill("3000");
  let dreq = page.waitForRequest((r) => /rpc\/create_lesson/.test(r.url()));
  await checkBtn.click();
  let df = (await dreq).postDataJSON().p_fields;
  check("月謝が未入力でも、会場費の金額だけで進める（「会場費が月謝を超えています」は出ない）。月謝は null、会場費 3,000円", await dlg.getByText("会場費が月謝を超えています。").count() === 0 && df.monthly_fee === null && df.venue_fee === 3000 && df.venue_rate === null, JSON.stringify(df));
  await dlg.getByLabel("月謝", { exact: true }).fill("0");
  dreq = page.waitForRequest((r) => /rpc\/create_lesson/.test(r.url()));
  await checkBtn.click();
  df = (await dreq).postDataJSON().p_fields;
  check("月謝が 0 のときも、比較しない。0 のまま保存せず、月謝なし（null）として扱う", await dlg.getByText("会場費が月謝を超えています。").count() === 0 && df.monthly_fee === null && df.venue_fee === 3000, JSON.stringify(df));
  await dlg.getByLabel("会場費（円）").fill("");
  await dlg.getByLabel("月謝", { exact: true }).fill("20000");
  await dlg.getByLabel("会場費（%）").fill("30");
  check("会場費を「%」で入れると金額が自動計算（月謝2万円の30% = 6,000円）", await val("会場費（円）") === "6000", await val("会場費（円）"));
  await dlg.getByLabel("会場費（円）").fill("5000");
  check("会場費を「金額」で入れると%が自動計算（5,000 ÷ 20,000 = 25%）", await val("会場費（%）") === "25", await val("会場費（%）"));
  await dlg.getByLabel("月謝", { exact: true }).fill("24000");
  check("最後に金額を入れていれば、月謝を変えても金額は保たれ%が計算し直される（5,000 ÷ 24,000 = 20.83%）", await val("会場費（円）") === "5000" && await val("会場費（%）") === "20.83", `${await val("会場費（円）")} / ${await val("会場費（%）")}`);
  await dlg.getByLabel("会場費（%）").fill("10");
  await dlg.getByLabel("月謝", { exact: true }).fill("30000");
  check("最後に%を入れていれば、月謝を変えても%は保たれ金額が計算し直される（30,000の10% = 3,000円）", await val("会場費（円）") === "3000", await val("会場費（円）"));
  check("講師の手取り（目安）が出る：¥30,000 − 会場費 ¥3,000 ＝ ¥27,000", ((await dlg.textContent()) ?? "").includes("¥27,000"));

  await dlg.getByLabel("部屋").first().selectOption("3");
  await dlg.getByLabel("曜日", { exact: true }).selectOption("5");
  await dlg.getByLabel("駐車場").fill("2");
  let req = page.waitForRequest((r) => /rpc\/create_lesson/.test(r.url()));
  await checkBtn.click();
  const dry = (await req).postDataJSON();
  const f = dry.p_fields;
  check("確認の依頼内容（確認だけ・曜日・時間・プラン・月謝・会場費・駐車場）",
    dry.p_dry_run === true && f.student_name === "テスト 生徒" && f.teacher === "三吉" && f.room_id === 3 && f.weekday === 5 && f.start_time === "16:00"
    && f.end_time === "17:00" && f.plan_count === 3 && f.monthly_fee === 30000 && f.venue_rate === 10 && f.venue_fee === 3000 && f.parking === 2, JSON.stringify(f));
  await page.waitForTimeout(400);
  const plan = (await page.getByTestId("lesson-plan").textContent().catch(() => "")) ?? "";
  check("1年分のうち「仮押さえできる3件・作れない2件」を事前に表示", plan.includes("仮押さえできる 3件") && plan.includes("作れない 2件"), plan.slice(0, 70));
  check("作れない日の理由（重複・定休日）が一覧で出る", plan.includes("重複：16:00〜17:00 生徒 3") && plan.includes("定休日"));
  req = page.waitForRequest((r) => /rpc\/create_lesson/.test(r.url()) && r.postDataJSON().p_dry_run === false);
  await dlg.getByRole("button", { name: "3件を仮押さえして登録する" }).click();
  await req;
  await page.waitForTimeout(400);
  check("登録後に結果（仮押さえ3件・作れなかった日2件）を表示", await dlg.getByText("定期レッスンを登録しました").count() === 1
    && await dlg.getByText(/仮押さえ 3件/).count() === 1 && await dlg.getByText(/作れなかった日 2件/).count() === 1);
  await dlg.getByRole("button", { name: "閉じる" }).last().click();
  await page.waitForTimeout(400);

  console.log("--- 管理画面：駐車場の上限を超えても、警告つきで登録できる");
  await page.getByRole("button", { name: "定期レッスンを登録", exact: true }).click();
  await page.waitForTimeout(300);
  await dlg.getByLabel("生徒名（必須）").fill("テスト 駐車場");
  await dlg.getByLabel("プラン").selectOption("4");
  await dlg.getByLabel("月謝", { exact: true }).fill("10000");
  await dlg.getByLabel("会場費（円）").fill("2000");
  await dlg.getByLabel("駐車場").fill("6");
  await dlg.getByRole("button", { name: "1年分を確認" }).click();
  await page.waitForTimeout(400);
  const plan2 = (await page.getByTestId("lesson-plan").textContent().catch(() => "")) ?? "";
  check("駐車場が上限を超える日が、警告の文（駐車場が9台を超えています（最大◯台））で出る", plan2.includes("駐車場が9台を超えています（最大10台）"), plan2.slice(0, 120));
  check("作れない日（重複）には、理由と「定期レッスンがすでに2件…」の説明が出る", plan2.includes("重複：16:00〜17:00") && plan2.includes("定期レッスンがすでに2件"), plan2.slice(0, 200));
  check("警告は「注意（登録はできます）」の一覧に出て、「作れない」には数えない", await dlg.getByTestId("plan-warn").count() === 1 && !plan2.includes("作れない 3件"));
  check("上限を超える日があっても「登録する」ボタンは押せる", await dlg.getByRole("button", { name: /仮押さえして登録する/ }).isEnabled());
  const failCreate = (r) => r.request().postDataJSON()?.p_dry_run === false ? r.fulfill({ status: 409, json: { code: "23P01", message: "conflicting key value violates exclusion constraint" } }) : r.fallback();
  await page.route(/\/rest\/v1\/rpc\/create_lesson/, failCreate);
  await dlg.getByRole("button", { name: /仮押さえして登録する/ }).click();
  await page.waitForTimeout(500);
  {
  const ad = page.getByRole("alertdialog");
  check("定期レッスンの登録を断られたとき：画面の真ん中にポップアップ（alertdialog）が出る。見出しは「登録できませんでした」、理由つき、押すまで消えない", await ad.count() === 1 && ((await ad.getByRole("heading").textContent()) ?? "") === "登録できませんでした" && ((await ad.textContent()) ?? "").includes("定期レッスンがすでに2件") && ((await ad.textContent()) ?? "").includes("×"), (await ad.textContent().catch(() => "")) ?? "");
  await page.waitForTimeout(1500);
  check("定期レッスンの登録を断られたとき：時間がたっても消えない。後ろの操作は止まる（背景が全面を覆う）", await ad.count() === 1 && await page.getByTestId("fail-backdrop").evaluate((e) => { const r = e.getBoundingClientRect(); return r.width >= innerWidth - 1 && r.height >= innerHeight - 1; }));
  await ad.getByRole("button", { name: "閉じる" }).click();
  await page.waitForTimeout(300);
  check("定期レッスンの登録を断られたとき：「閉じる」で消える", await ad.count() === 0);
  }
  check("警告（9台超）は、ポップアップではなく黄色の帯のまま（登録の確認の一覧）", await dlg.getByTestId("plan-warn").count() === 1);
  await page.unroute(/\/rest\/v1\/rpc\/create_lesson/, failCreate);
  await closeSheet(page);

  console.log("--- 管理画面：定期レッスンの編集・終了");
  await items.nth(0).locator("button").click();
  await page.waitForTimeout(400);
  check("編集では曜日・時間・部屋は変えられず、内容が表示される", (await dlg.textContent())?.includes("毎週金曜 16:00〜17:00　L-1") === true && await dlg.getByLabel("曜日", { exact: true }).count() === 0);
  check("月謝・会場費・駐車場が入っている", await val("月謝") === "12000" && await val("会場費（%）") === "25" && await val("会場費（円）") === "3000" && await val("駐車場") === "2");
  await dlg.getByLabel("駐車場").fill("3");
  req = page.waitForRequest((r) => /rpc\/update_lesson/.test(r.url()));
  await dlg.getByRole("button", { name: "保存", exact: true }).click();
  const upd = (await req).postDataJSON();
  check("保存すると update_lesson に反映される（駐車場 3台・プラン・月謝）", upd.p_id === 1 && upd.p_fields.parking === 3 && upd.p_fields.plan_count === 4 && upd.p_fields.monthly_fee === 12000, JSON.stringify(upd.p_fields).slice(0, 120));
  await page.waitForTimeout(400);
  await items.nth(1).locator("button").click();
  await page.waitForTimeout(400);
  await dlg.getByRole("button", { name: "保存", exact: true }).click();
  check("未設定の定期は、会場費を入れるまで保存できない（プランは要らない）", await dlg.getByText("会場費（%か金額）を入力してください。").count() === 1 && await dlg.getByText("プラン（月2回・3回・4回）を選んでください。").count() === 0);
  check("編集画面に「月謝は空でもよい。会場費だけでも保存できる」と書いてある", ((await dlg.textContent()) ?? "").includes("空でもかまいません。会場費だけでも保存できます"));
  // 月謝は未入力のまま、会場費だけで保存できる。月謝が入っているときは、今までどおり比較する
  await dlg.getByLabel("プラン").selectOption("4");
  await dlg.getByLabel("会場費（円）").fill("3000");
  await dlg.getByLabel("月謝", { exact: true }).fill("2000");
  await dlg.getByRole("button", { name: "保存", exact: true }).click();
  check("月謝が入っていて、会場費がそれより多いときは、今までどおり「会場費が月謝を超えています」で保存できない", await dlg.getByText("会場費が月謝を超えています。").count() === 1);
  await dlg.getByLabel("月謝", { exact: true }).fill("");
  req = page.waitForRequest((r) => /rpc\/update_lesson/.test(r.url()));
  await dlg.getByRole("button", { name: "保存", exact: true }).click();
  const uf = (await req).postDataJSON().p_fields;
  check("月謝を空にすると、会場費だけで保存できる（update_lesson：月謝 null・会場費 3,000円）", uf.monthly_fee === null && uf.venue_fee === 3000 && uf.plan_count === 4, JSON.stringify(uf));
  await page.waitForTimeout(400);
  await items.nth(1).locator("button").click();
  await page.waitForTimeout(400);
  check("終了日が入っている定期（旧 定期 太郎）でも「この定期を終了」が出る（今日以降の枠を開放する手段が残る）", await dlg.getByRole("button", { name: "この定期を終了" }).count() === 1);
  await closeSheet(page);
  await items.nth(0).locator("button").click();
  await page.waitForTimeout(400);
  check("終了日が空の定期では「この定期を終了」が出る", await dlg.getByRole("button", { name: "この定期を終了" }).count() === 1);
  page.on("dialog", (d) => d.accept());
  req = page.waitForRequest((r) => /rpc\/end_lesson/.test(r.url()));
  await dlg.getByRole("button", { name: "この定期を終了" }).click();
  const end = (await req).postDataJSON();
  check("「この定期を終了」で end_lesson（今日以降の枠を開放）", end.p_id === 1 && end.p_from === DAY, JSON.stringify(end));
  await page.waitForTimeout(400);

  console.log("--- 管理画面：設定（講師・定期レッスン・駐車場）");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  const nav = page.getByRole("navigation", { name: "設定の項目" });
  await nav.getByRole("button", { name: "講師", exact: true }).click();
  await page.waitForTimeout(300);
  check("講師マスタが並ぶ（4人・停止中の扇も一覧にある）", await page.getByRole("list", { name: "講師一覧" }).locator("li").count() === 4);
  await nav.getByRole("button", { name: "定期レッスン", exact: true }).click();
  await page.waitForTimeout(300);
  check("前後の余白30分・駐車場の上限9台・案内の切り替え4台が出る",
    await page.getByLabel("定期レッスンの前後の余白（分）").inputValue() === "30" && await page.getByLabel("駐車場の上限（台）").inputValue() === "9"
    && await page.getByLabel("一般画面で「利用できません」に切り替える台数").inputValue() === "4"
    && await page.getByLabel("来月分の「チェックの外し忘れ」を出し始める日（毎月）").inputValue() === "20");
  await page.getByLabel("駐車場の上限（台）").fill("8");
  await page.getByLabel("定期レッスンの前後の余白（分）").fill("45");
  await page.getByLabel("来月分の「チェックの外し忘れ」を出し始める日（毎月）").fill("25");
  req = page.waitForRequest((r) => /shop_settings/.test(r.url()) && r.method() === "PATCH");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const st = (await req).postDataJSON();
  check("設定を保存できる（余白45分・上限8台・警告は毎月25日から）", st.lesson_buffer_min === 45 && st.parking_limit === 8 && st.parking_notice_threshold === 4 && st.lesson_warn_from_day === 25, JSON.stringify(st));
  await page.getByLabel("来月分の「チェックの外し忘れ」を出し始める日（毎月）").fill("29");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  check("警告を出し始める日は 1〜28 日だけ", await page.getByText("1〜28 日の間にしてください").count() === 1);
  await ctx.close();
}

// ───────── 管理画面：月末の確定・臨時変更・外し忘れの警告（フェーズ②） ─────────
// 今日は 2026-11-27。山本 花（金・月4回）は12月が 12/4・12/11・12/25 ＋ 臨時変更の 12/19(土) で4回、
// 鈴木 次郎（水・月2回）は12月の水曜5回すべてが仮押さえのまま（外し忘れ）
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  const dlg = page.getByRole("dialog");
  console.log("--- 管理画面：外し忘れの警告");
  await page.waitForTimeout(600);
  check("定期レッスンのタブに赤い印が付く", await page.getByRole("banner").getByRole("button", { name: "定期レッスン", exact: true }).locator("i").count() === 1);
  await page.getByRole("banner").getByRole("button", { name: "定期レッスン", exact: true }).click();
  await page.waitForTimeout(500);
  const att = (await page.getByTestId("attention").textContent()) ?? "";
  check("「チェックの外し忘れがあります」と、定期・月・回数・プランが出る", att.includes("チェックの外し忘れがあります") && att.includes("鈴木 次郎 12月（5回／プラン月2回）"), att.slice(0, 90));
  check("プランと合っている山本 花は警告に出ない", !att.includes("山本 花"));

  console.log("--- 管理画面：月末の確定（✓の付け外し）");
  await page.getByRole("button", { name: "月末の確定", exact: true }).click();
  await page.waitForTimeout(500);
  // 一覧から隠れている終了済みの定期も、過去の月の確定では今までどおり出る（10月の2回）
  await page.getByRole("button", { name: "前の月" }).click(); await page.getByRole("button", { name: "前の月" }).click();
  await page.waitForTimeout(500);
  check("終了済みの定期（終了 花子）の過去分（2026年10月・2回）は、月末の確定にも出る", await page.getByText("2026年10月").count() === 1 && await page.locator('li[data-lesson="5"]').count() === 1, "");
  await page.getByRole("button", { name: "次の月" }).click(); await page.getByRole("button", { name: "次の月" }).click();
  await page.waitForTimeout(500);
  check("初期の月は翌月（2026年12月）", await page.getByText("2026年12月").count() === 1);
  const sum = (await page.getByTestId("month-summary").textContent()) ?? "";
  check("この月に回がある定期2件・未確定2件・プランと合わない1件", sum.includes("2件中") && sum.includes("未確定 2件") && sum.includes("プランと合わない 1件"), sum);
  const card = (id) => page.locator(`li[data-lesson="${id}"]`);
  const chip = (id, d) => card(id).locator(`li[data-date="${d}"] button[aria-pressed]`);
  check("鈴木 次郎：候補日5件はすべて✓（初期）で、✓5／月2回が赤い警告", (await card(3).getByTestId("count").textContent())?.includes("✓ 5／月2回") === true
    && await card(3).getByRole("alert").count() === 1 && await card(3).locator('button[aria-pressed="true"]').count() === 5);
  check("山本 花：✓4／月4回（臨時変更の回も数える）で警告なし", (await card(1).getByTestId("count").textContent())?.includes("✓ 4／月4回") === true && await card(1).getByRole("alert").count() === 0);
  check("臨時変更した回は押せない印（臨時 10:00〜 L-1）で出る", ((await card(1).locator('li[data-date="2026-12-19"]').textContent()) ?? "").includes("臨時 10:00〜 L-1"));

  for (const d of ["2026-12-09", "2026-12-16", "2026-12-30"]) await chip(3, d).click();
  check("3日の✓を外すと ✓2／月2回 になり、警告が消える", (await card(3).getByTestId("count").textContent())?.includes("✓ 2／月2回") === true && await card(3).getByRole("alert").count() === 0);
  check("外した日は「開放」と表示される", ((await chip(3, "2026-12-09").textContent()) ?? "").includes("開放") && (await chip(3, "2026-12-09").getAttribute("aria-pressed")) === "false");
  check("まとめて確定のボタンが出る（2件）", await page.getByRole("button", { name: "この月をまとめて確定（2件）" }).count() === 1);

  let req = page.waitForRequest((r) => /rpc\/confirm_lesson_months/.test(r.url()));
  await page.getByRole("button", { name: "この月をまとめて確定（2件）" }).click();
  const body = (await req).postDataJSON();
  const byLesson = Object.fromEntries(body.p_items.map((x) => [x.lesson, x.days]));
  check("確定の依頼：月は 2026-12-01、鈴木は ✓の 12/2・12/23 だけ", body.p_month === "2026-12-01" && byLesson[3]?.join(",") === "2026-12-02,2026-12-23", JSON.stringify(body));
  check("山本は 12/4・12/11・12/25（臨時変更の回は送らない）", byLesson[1]?.join(",") === "2026-12-04,2026-12-11,2026-12-25", JSON.stringify(byLesson[1]));
  await page.waitForTimeout(500);
  check("確定の結果が出る（確定5件）", ((await page.getByTestId("confirm-result").textContent().catch(() => "")) ?? "").includes("確定 5件"));

  console.log("--- 管理画面：プランと合わないまま確定するとき");
  await chip(3, "2026-12-09").click();
  let msg = "";
  page.once("dialog", (d) => { msg = d.message(); d.dismiss(); });
  let called = false;
  page.on("request", (r) => { if (/rpc\/confirm_lesson_months/.test(r.url())) called = true; });
  await card(3).getByRole("button", { name: /を確定する|もう一度確定する/ }).click();
  await page.waitForTimeout(300);
  check("確認のダイアログに「✓4回（プラン 月2回）」と出る（モックは確定後も状態が変わらないので、再読み込みで5回に戻り、1日外して4回）", msg.includes("鈴木 次郎：✓ 4回（プラン 月2回）"), msg);
  check("やめると確定の依頼は送られない", !called);

  console.log("--- 管理画面：臨時変更（この1回だけ）");
  await card(1).locator('li[data-date="2026-12-11"] >> text=臨時変更').click();
  await page.waitForTimeout(400);
  check("臨時変更の画面が開き、元の枠が出る", await dlg.getByText("臨時変更（この1回だけ）").count() === 1 && ((await dlg.textContent()) ?? "").includes("元の枠：12月11日(金) 16:00〜 L-1"));
  await dlg.locator('input[type="date"]').fill("2026-12-12");
  await dlg.getByLabel("臨時の開始時刻").selectOption(String(10 * 60));
  await dlg.getByLabel("臨時の部屋").selectOption("4");
  req = page.waitForRequest((r) => /rpc\/move_lesson_session/.test(r.url()));
  await dlg.getByRole("button", { name: "この1回だけ変更する" }).click();
  const mv = (await req).postDataJSON();
  check("move_lesson_session に 12/12 10:00〜11:00・M-3 が送られる",
    mv.p_start === "2026-12-12T10:00:00+09:00" && mv.p_end === "2026-12-12T11:00:00+09:00" && mv.p_room === 4 && typeof mv.p_reservation === "number", JSON.stringify(mv));
  await page.waitForTimeout(500);
  await card(1).locator('li[data-date="2026-12-19"] >> text=臨時変更を見る').click();
  await page.waitForTimeout(400);
  check("臨時変更した回には「元の曜日・時間に戻す」がある（元：12/18）", await dlg.getByRole("button", { name: "元の曜日・時間に戻す" }).count() === 1 && ((await dlg.textContent()) ?? "").includes("元の枠：12月18日(金) 16:00〜"));
  page.once("dialog", (d) => d.accept());
  req = page.waitForRequest((r) => /rpc\/unmove_lesson_session/.test(r.url()));
  await dlg.getByRole("button", { name: "元の曜日・時間に戻す" }).click();
  check("戻す操作が送られる", !!(await req).postDataJSON().p_reservation);
  await page.waitForTimeout(400);

  console.log("--- 管理画面：予約表から臨時変更");
  await page.getByRole("banner").getByRole("button", { name: "予約表", exact: true }).click();
  await page.waitForTimeout(600);
  await page.locator('[data-item="4"]').click();
  await page.waitForTimeout(400);
  check("定期レッスンの回を開くと、一番上に大きな「この1回だけ日時・部屋を変える」がある", await dlg.getByTestId("lesson-move").count() === 1 && await dlg.getByText("定期レッスン", { exact: true }).count() >= 1);
  const topY = (await dlg.getByRole("button", { name: "この1回だけ日時・部屋を変える" }).boundingBox())?.y ?? 9999, dateY = (await dlg.getByLabel("利用日").boundingBox())?.y ?? 0;
  check("そのボタンは、日付などの入力欄より上（一番上）にあり、高さ44px以上で押しやすい", topY < dateY && ((await dlg.getByRole("button", { name: "この1回だけ日時・部屋を変える" }).boundingBox())?.height ?? 0) >= 44, `${topY} < ${dateY}`);
  check("定期レッスンの回では「料金の手動修正」は出ず、「会場費は、その月の請求で直します。」と書いてある。以前入れた手動修正（¥10,000）はそのまま残っていると案内する",
    await dlg.getByLabel("料金の手動修正（税抜）").count() === 0 && ((await dlg.getByTestId("lesson-fee-note").textContent()) ?? "").includes("会場費は、その月の請求で直します。") && ((await dlg.getByTestId("lesson-fee-note").textContent()) ?? "").includes("¥10,000"));
  await dlg.getByRole("button", { name: /売上 → 会場費（11月）を開く/ }).click();
  await page.waitForTimeout(600);
  check("そのボタンで、売上 → 会場費（定期レッスン）の11月が開く（予約の編集は閉じる）", await page.locator('[role="dialog"]').count() === 0
    && (await page.getByRole("button", { name: "会場費（定期レッスン）", exact: true }).getAttribute("aria-pressed")) === "true" && ((await page.locator("main").textContent()) ?? "").includes("山本 花"));
  await page.getByRole("banner").getByRole("button", { name: "予約表", exact: true }).click();
  await page.waitForTimeout(500);
  await page.locator('[data-item="4"]').click();
  await page.waitForTimeout(400);
  await dlg.getByRole("button", { name: "この1回だけ日時・部屋を変える" }).click();
  await page.waitForTimeout(400);
  check("押すと臨時変更の画面に切り替わる（生徒 12）", await dlg.getByText("臨時変更（この1回だけ）").count() === 1 && await dlg.getByRole("heading", { name: "生徒 12" }).count() === 1);
  await ctx.close();
}
{
  // スマホ：会場費の請求はカード表示で、入金の選択が横スクロールなしで押せる
  const ctx = await browser.newContext({ ...devices["iPhone 13"], defaultBrowserType: undefined, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面（スマホ）：会場費の請求");
  await page.getByRole("button", { name: "売上", exact: true }).click();
  await page.getByRole("button", { name: "会場費（定期レッスン）", exact: true }).click();
  await page.waitForTimeout(600);
  const cards = page.getByRole("list", { name: "会場費の請求（カード）" }).locator("li");
  check("請求がカードで3件並ぶ（表は出ない）", await cards.count() === 3 && !(await page.getByRole("table", { name: "会場費の請求" }).isVisible()));
  const sel = page.getByLabel("山本 花 の入金状況", { exact: true });
  await sel.scrollIntoViewIfNeeded();
  const sb = await sel.boundingBox();
  check("入金の選択が画面の幅の中にあり、高さ40px以上で押しやすい", !!sb && sb.x >= 0 && sb.x + sb.width <= 390 && sb.height >= 40, sb ? `x=${Math.round(sb.x)} w=${Math.round(sb.width)} h=${Math.round(sb.height)}` : "なし");
  const req = page.waitForRequest((r) => /lesson_bills/.test(r.url()) && r.method() === "PATCH");
  await sel.selectOption("paid");
  check("カードからも入金済にできる", (await req).postDataJSON().status === "paid");
  const tl = page.getByRole("list", { name: "講師別の請求" });
  const tb = await tl.boundingBox();
  check("講師別の請求が右にはみ出さない", !!tb && tb.x + tb.width <= 391, tb ? `右端 ${Math.round(tb.x + tb.width)}px` : "なし");
  check("画面全体が横にはみ出さない", !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await ctx.close();
}
{
  // 警告を出し始める日が設定で変わる：今日は 11/27。毎月28日からにすると、来月（12月）分の警告はまだ出ない
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url, { shop: { ...SHOP, lesson_warn_from_day: 28 } });
  console.log("--- 管理画面：警告を出し始める日（設定）");
  await page.waitForTimeout(600);
  check("毎月28日からの設定なら、27日の時点で来月分の警告は出ない（赤い印もなし）",
    await page.getByRole("banner").getByRole("button", { name: "定期レッスン", exact: true }).locator("i").count() === 0);
  await page.getByRole("banner").getByRole("button", { name: "定期レッスン", exact: true }).click();
  await page.waitForTimeout(400);
  check("「チェックの外し忘れがあります」も出ない", await page.getByTestId("attention").count() === 0);
  await ctx.close();
}
{
  // スマホ：日付を大きなボタンで付け外しできる
  const ctx = await browser.newContext({ ...devices["iPhone 13"], defaultBrowserType: undefined, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面（スマホ）：月末の確定");
  await page.getByRole("banner").getByRole("button", { name: "定期レッスン", exact: true }).click();
  await page.getByRole("button", { name: "月末の確定", exact: true }).click();
  await page.waitForTimeout(500);
  const target = page.locator('li[data-lesson="3"] li[data-date="2026-12-09"] button[aria-pressed]');
  await target.scrollIntoViewIfNeeded();
  const b = await target.boundingBox();
  check("日付のボタンは指で押しやすい大きさ（高さ48px以上）", !!b && b.height >= 48, b ? `高さ${Math.round(b.height)}px` : "なし");
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForTimeout(200);
  check("タップで✓が外れる（✓4／月2回）", ((await page.locator('li[data-lesson="3"]').getByTestId("count").textContent()) ?? "").includes("✓ 4／月2回"));
  const over = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check("横にはみ出さない", !over);
  await ctx.close();
}

// ───────── 管理画面：会場費の請求・入金（フェーズ④） ─────────
// 2026年11月の請求：山本 花 3,000円（未収）・鈴木 次郎 2,000円（入金済）・田中 美咲 2,500円（未収）＝ 7,500円（入金済 2,000・未収 5,500）
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面：会場費の請求・入金");
  await page.getByRole("button", { name: "売上", exact: true }).click();
  await page.getByRole("button", { name: "会場費（定期レッスン）", exact: true }).click();
  await page.waitForTimeout(600);
  const sumText = async () => (await page.getByTestId("venue-summary").textContent()) ?? "";
  let t = await sumText();
  check("会場費の合計 ¥7,500（3件）・入金済 ¥2,000・未収 ¥5,500", t.includes("3件¥7,500") && t.includes("入金済¥2,000") && t.includes("未収¥5,500"), t);
  const rows = page.getByRole("table", { name: "会場費の請求" }).locator("tbody tr");
  check("請求が3件並び、未収の2件は強調される", await rows.count() === 3 && await page.locator("tr[data-unpaid]").count() === 2);
  check("定期レッスンの内容（プラン・月謝・会場費と%）が出る", ((await rows.first().textContent()) ?? "").includes("月4回") && ((await rows.first().textContent()) ?? "").includes("¥12,000") && ((await rows.first().textContent()) ?? "").includes("¥3,000"));
  check("未設定の定期レッスンがあれば知らせる（請求を作っていない）", await page.getByText(/未設定の定期レッスンが 1件/).count() === 1);
  const teachers = (await page.getByRole("list", { name: "講師別の請求" }).textContent()) ?? "";
  check("講師別：高山 2件 ¥5,500 未収 ¥5,500／三吉 1件 ¥2,000 入金済", teachers.includes("高山2件¥5,500未収 ¥5,500") && teachers.includes("三吉1件¥2,000入金済"), teachers);

  let req = page.waitForRequest((r) => /lesson_bills/.test(r.url()) && r.method() === "PATCH");
  await page.getByLabel("山本 花 の入金", { exact: true }).selectOption("paid");
  let body = (await req).postDataJSON();
  check("入金済にすると、状況と入金日（今日）が保存される", body.status === "paid" && body.paid_on === DAY, JSON.stringify(body));
  await page.waitForTimeout(300);
  t = await sumText();
  check("入金済にすると、集計が変わる（入金済 ¥5,000・未収 ¥2,500）", t.includes("入金済¥5,000") && t.includes("未収¥2,500"), t);
  req = page.waitForRequest((r) => /lesson_bills/.test(r.url()) && r.method() === "PATCH");
  await page.getByLabel("山本 花 の入金", { exact: true }).selectOption("unpaid");
  body = (await req).postDataJSON();
  check("未収に戻すと入金日は消える", body.status === "unpaid" && body.paid_on === null, JSON.stringify(body));

  page.once("dialog", (d) => d.accept());
  req = page.waitForRequest((r) => /lesson_bills/.test(r.url()) && r.method() === "PATCH");
  await page.getByRole("button", { name: "この月の未収をすべて入金済みにする" }).click();
  const pr = await req;
  check("「未収をすべて入金済みにする」で、未収の請求だけがまとめて入金済みになる", pr.postDataJSON().status === "paid" && /id=in\./.test(decodeURIComponent(pr.url())), decodeURIComponent(pr.url()).slice(-40));

  await rows.first().getByRole("button", { name: "金額・備考" }).click();
  await page.waitForTimeout(300);
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("請求の会場費").fill("13000");
  await dlg.getByRole("button", { name: "保存", exact: true }).click();
  check("会場費が月謝を超える金額は保存できない", await dlg.getByText("会場費が月謝を超えています。").count() === 1);
  await dlg.getByLabel("請求の会場費").fill("4000");
  await dlg.getByLabel("請求の備考").fill("月の途中から開始");
  req = page.waitForRequest((r) => /lesson_bills/.test(r.url()) && r.method() === "PATCH");
  await dlg.getByRole("button", { name: "保存", exact: true }).click();
  body = (await req).postDataJSON();
  check("金額と備考を直せる（4,000円・月謝の33.33%・備考つき）", body.venue_fee === 4000 && body.venue_rate === 33.33 && body.note === "月の途中から開始", JSON.stringify(body));

  const dl = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV（この月の会場費）" }).click();
  const file = await (await dl).path();
  const csv = (await import("node:fs")).readFileSync(file, "utf8");
  check("CSV：文字化けしない（BOM つき）・見出しと3件・入金状況が入る",
    csv.startsWith("\ufeff対象月,生徒,講師,コース,プラン,月謝,会場費（%）,会場費（円）,入金状況,入金日,備考") && csv.split("\r\n").length === 4 && csv.includes("山本 花") && csv.includes("鈴木 次郎,三吉,ギター,月2回,8000,25,2000,入金済,2026-11-05"), csv.slice(0, 120));

  await page.getByRole("button", { name: "次の月" }).click();
  await page.waitForTimeout(500);
  check("次の月（12月）に移ると、その月の請求（山本 花 ¥3,000）だけが出る", await rows.count() === 1 && (await sumText()).includes("1件¥3,000"));

  console.log("--- 管理画面：ダッシュボードの会場費");
  await page.getByRole("button", { name: "ダッシュボード", exact: true }).click();
  await page.waitForTimeout(800);
  const v = (await page.getByTestId("venue-section").textContent()) ?? "";
  check("会場費 ¥7,500（3件）・前月との差・未収 ¥5,500", v.includes("会場費・3件¥7,500") && v.includes("前月 ¥0（差 +¥7,500）") && v.includes("未収 ¥5,500"), v.slice(0, 120));
  check("売上合計（貸出＋会場費）= ¥3,300 ＋ ¥7,500 = ¥10,800", v.includes("¥10,800") && v.includes("貸出 ¥3,300 ＋ 会場費 ¥7,500"));
  check("講師別の会場費が出る（高山 ¥5,500・三吉 ¥2,000）", ((await page.getByRole("list", { name: "講師別の会場費" }).textContent()) ?? "").includes("高山") && ((await page.getByRole("list", { name: "講師別の会場費" }).textContent()) ?? "").includes("¥5,500"));
  await ctx.close();
}

// ───────── 管理画面：一般来店の行（フェーズ⑤） ─────────
// 今日の 11/27：定期レッスン 16:00〜17:00（5台）と 17:00〜18:00（4台）→ 前後30分を含むと 15:30〜17:30 が5台、16:30〜17:30 は重なって9台（上限9台）
//   来店予定の車：山田様（15:00・在店30分・1台）、佐々木様（15:00・時間なし＝60分・1台）
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面：一般来店の行");
  const row = page.locator("[data-top-row]");
  await row.waitFor(); await page.waitForTimeout(500);   // 来店予定・不在の読み込みを待つ
  check("予約表の一番上に「一般来店」の行がある", await row.count() === 1 && ((await row.textContent()) ?? "").includes("一般来店"));
  const marks = (await row.locator("[data-visit-mark]").allTextContents()).map((x) => x.trim());
  check("来店予定は点（時刻と件数だけ）：「11:00頃 1件」「15:00頃 2件」。名前は出ない", marks.join("|") === "11:00頃 1件|15:00頃 2件" && !((await row.textContent()) ?? "").includes("山田"), marks.join("|"));
  const ab = ((await row.locator("[data-absence]").textContent()) ?? "").trim();
  check("不在は帯で「扇 不在 13:00〜15:00　外出」", ab === "扇 不在 13:00〜15:00　外出", ab);
  const runs = await row.locator("[data-run]").evaluateAll((els) => els.map((e) => ({ t: e.textContent.trim(), near: e.hasAttribute("data-near"), title: e.getAttribute("title") })));
  const txt = runs.map((r) => r.t).join("|");
  check("駐車場の帯（「来2」＝来店の車だけ）：9:30〜12:00 は単発の通常レッスン3台、15:00〜15:30 は来店2台、15:30〜16:00 は 定期5＋来店1、16:00〜16:30 は5、16:30〜17:30 は9、17:30〜18:30 は4",
    txt === "3|来2|5＋1|5|9|4", txt);
  check("上限（9台）に達する 16:30〜17:30 だけが強調（赤）される", runs.map((r) => r.near).join(",") === "false,false,false,false,true,false", runs.map((r) => r.near).join(","));
  check("台数のうち、来店予定の車は「目安」として別に数えられる（定期レッスンの上限判定には入らない）", runs[2].title.includes("定期レッスン 5台＋来店予定 1台") && runs[1].title.includes("定期レッスン 0台＋来店予定 2台"), runs[2].title);
  check("単発の通常レッスン（定期ではない）の台数も帯に入る（9:30〜12:00・前後30分を含む）", runs[0].title.includes("9:30〜12:00") && runs[0].title.includes("定期レッスン 3台"), runs[0].title);

  console.log("--- 管理画面：来店予定の詳細・追加・削除");
  const dlg = page.getByRole("dialog");
  await row.locator('[data-visit-mark="900"]').click();
  await page.waitForTimeout(400);
  const lt = (await dlg.textContent()) ?? "";
  check("印を押すと、その時刻の来店予定が一覧で開く（名前・連絡先・目的・お車・在店時間・備考・受付担当）",
    lt.includes("15:00頃　2件") && lt.includes("山田 様") && lt.includes("修理の相談") && lt.includes("090-3333-4444") && lt.includes("あり・1台") && lt.includes("在店 約30分") && lt.includes("ギターの調整") && lt.includes("受付担当：受付"), lt.slice(0, 120));
  await dlg.getByRole("button", { name: "この時刻に追加" }).click();
  await page.waitForTimeout(300);
  check("追加の入力画面：時刻の初期値は 15:00", await dlg.getByLabel("来店予定の時刻").inputValue() === "900");
  await dlg.getByRole("button", { name: "保存" }).click();
  check("名前がないと保存できない", await dlg.getByText("名前を入力してください。").count() === 1);
  await dlg.getByLabel("来店者の名前").fill("高橋 様");
  await dlg.getByLabel("来店者の連絡先").fill("080-0000-1111");
  await dlg.getByLabel("来店の目的").selectOption("repair");
  await dlg.getByLabel("お車の利用").selectOption("yes");
  await dlg.getByLabel("お車の台数").fill("2");
  await dlg.getByLabel("おおよその在店時間").selectOption("45");
  await dlg.getByLabel("来店予定の備考").fill("バイオリンの弦");
  let req = page.waitForRequest((r) => /\/rest\/v1\/visits/.test(r.url()) && r.method() === "POST");
  await dlg.getByRole("button", { name: "保存" }).click();
  const vb = (await req).postDataJSON();
  check("来店予定の保存内容（時刻・名前・連絡先・目的・台数・在店時間・備考・受付担当）",
    vb.visit_at === t("15:00") && vb.name === "高橋 様" && vb.contact === "080-0000-1111" && vb.purpose === "repair" && vb.cars === 2 && vb.stay_minutes === 45 && vb.note === "バイオリンの弦" && vb.staff === "admin", JSON.stringify(vb));
  await page.waitForTimeout(400);
  await row.locator('[data-visit-mark="660"]').click();
  await page.waitForTimeout(300);
  await dlg.getByRole("button", { name: "編集" }).click();
  await page.waitForTimeout(300);
  page.once("dialog", (d) => d.accept());
  req = page.waitForRequest((r) => /\/rest\/v1\/visits/.test(r.url()) && r.method() === "PATCH");
  await dlg.getByRole("button", { name: "削除" }).click();
  check("削除は行を残して削除日時を入れる", !!(await req).postDataJSON().deleted_at);
  await page.waitForTimeout(300);

  console.log("--- 管理画面：不在の追加・編集");
  await page.getByRole("button", { name: "不在を追加" }).click();
  await page.waitForTimeout(300);
  await dlg.getByRole("button", { name: "保存" }).click();
  check("担当者がないと保存できない", await dlg.getByText("担当者の名前を入力してください。").count() === 1);
  await dlg.getByLabel("不在の担当者").fill("三吉");
  await dlg.getByLabel("不在の開始時刻").selectOption(String(10 * 60));
  await dlg.getByLabel("不在の終了時刻").selectOption(String(9 * 60));
  await dlg.getByRole("button", { name: "保存" }).click();
  check("終了が開始より前なら保存できない", await dlg.getByText("終了は開始より後にしてください。").count() === 1);
  await dlg.getByLabel("不在の終了時刻").selectOption(String(12 * 60));
  await dlg.getByLabel("不在の理由").fill("納品");
  req = page.waitForRequest((r) => /\/rest\/v1\/absences/.test(r.url()) && r.method() === "POST");
  await dlg.getByRole("button", { name: "保存" }).click();
  const abody = (await req).postDataJSON();
  check("不在の保存内容（担当者・10:00〜12:00・理由）", abody.staff_name === "三吉" && abody.start_at === t("10:00") && abody.end_at === t("12:00") && abody.reason === "納品", JSON.stringify(abody));
  await page.waitForTimeout(400);
  await row.locator("[data-absence]").click();
  await page.waitForTimeout(300);
  check("不在の帯を押すと編集画面（担当者・理由が入っている）", await dlg.getByLabel("不在の担当者").inputValue() === "扇" && await dlg.getByLabel("不在の理由").inputValue() === "外出");
  check("既存の不在の編集画面には「来店予定／不在」の切り替えは出ない", await dlg.getByRole("group", { name: "登録する内容" }).count() === 0);
  await closeSheet(page);

  console.log("--- 管理画面：一般来店の行の空いているところから登録");
  const topPt = async (time, dx = 7) => {
    const tr = page.locator("[data-top-track]");
    await tr.evaluate((el, x) => { el.closest("[data-timeline]").scrollLeft = Math.max(0, x - 140); }, (M(time) - ADMIN_OPEN) * PX);
    const b = await tr.boundingBox();
    return { x: b.x + (M(time) - ADMIN_OPEN) * PX + dx, y: b.y + b.height - 8 };
  };
  const tap = async (time) => { const p = await topPt(time); await page.mouse.click(p.x, p.y); await page.waitForTimeout(400); };
  await tap("19:00");
  check("空いているところをタップすると、その時刻（19:00）で来店予定のフォームが開く（在店時間は指定なし）",
    await dlg.getByLabel("来店予定の時刻").inputValue() === String(19 * 60) && await dlg.getByLabel("おおよその在店時間").inputValue() === "" && await dlg.getByLabel("来店者の名前").count() === 1);
  const sw = dlg.getByRole("group", { name: "登録する内容" });
  check("フォームの上に「来店予定／不在」の切り替えがあり、いまは「来店予定」", await sw.count() === 1
    && await sw.getByRole("button", { name: "来店予定" }).getAttribute("aria-pressed") === "true" && await sw.getByRole("button", { name: "不在" }).getAttribute("aria-pressed") === "false");
  await dlg.getByLabel("来店者の名前").fill("飛び込み 様");
  req = page.waitForRequest((r) => /\/rest\/v1\/visits/.test(r.url()) && r.method() === "POST");
  await dlg.getByRole("button", { name: "保存" }).click();
  const tb = (await req).postDataJSON();
  check("そのまま保存すると、19:00 の来店予定として保存される（在店時間なし）", tb.visit_at === t("19:00") && tb.name === "飛び込み 様" && tb.stay_minutes === null, JSON.stringify(tb));
  await page.waitForTimeout(400);

  // ドラッグ：19:30〜20:30 → 来店 19:30、おおよその在店時間 60分
  const a = await topPt("19:30"), b = await topPt("20:15");
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 });
  check("ドラッグ中は選んでいる範囲（19:30-20:30）が出る", ((await page.getByTestId("tl-preview").textContent()) ?? "").includes("19:30-20:30"));
  await page.mouse.up(); await page.waitForTimeout(400);
  check("ドラッグした範囲は「おおよその在店時間」に入る（19:30 来店・60分）",
    await dlg.getByLabel("来店予定の時刻").inputValue() === String(19 * 60 + 30) && await dlg.getByLabel("おおよその在店時間").inputValue() === "60");

  // 不在に切り替え：同じ時刻から、不在のフォーム
  await dlg.getByRole("group", { name: "登録する内容" }).getByRole("button", { name: "不在" }).click();
  await page.waitForTimeout(400);
  check("「不在」に切り替えると、不在のフォームが開き、時間は選んだ範囲（19:30〜20:30）が入る",
    await dlg.getByLabel("不在の担当者").count() === 1 && await dlg.getByLabel("不在の開始時刻").inputValue() === String(19 * 60 + 30) && await dlg.getByLabel("不在の終了時刻").inputValue() === String(20 * 60 + 30));
  await dlg.getByLabel("不在の担当者").fill("高山");
  req = page.waitForRequest((r) => /\/rest\/v1\/absences/.test(r.url()) && r.method() === "POST");
  await dlg.getByRole("button", { name: "保存" }).click();
  const ab2 = (await req).postDataJSON();
  check("不在として保存される（高山・19:30〜20:30）", ab2.staff_name === "高山" && ab2.start_at === t("19:30") && ab2.end_at === t("20:30"), JSON.stringify(ab2));
  await page.waitForTimeout(400);
  await tap("19:00");
  await dlg.getByRole("group", { name: "登録する内容" }).getByRole("button", { name: "不在" }).click();
  await page.waitForTimeout(300);
  await dlg.getByRole("group", { name: "登録する内容" }).getByRole("button", { name: "来店予定" }).click();
  await page.waitForTimeout(300);
  check("「来店予定」に戻すこともでき、時刻は同じ（19:00）", await dlg.getByLabel("来店者の名前").count() === 1 && await dlg.getByLabel("来店予定の時刻").inputValue() === String(19 * 60));
  await closeSheet(page);
  check("既存の来店予定の印を押す動きはそのまま（一覧が開く）と、「来店予定を追加」「不在を追加」のボタンも残っている",
    await (async () => { await row.locator('[data-visit-mark="900"]').click(); await page.waitForTimeout(300); const ok1 = ((await dlg.textContent()) ?? "").includes("15:00頃　2件"); await closeSheet(page); return ok1; })()
    && await page.getByRole("button", { name: "来店予定を追加" }).count() === 1 && await page.getByRole("button", { name: "不在を追加" }).count() === 1);
  await ctx.close();
}
{
  // スマホ（タッチ）：一般来店の行の空いているところをタップ
  const ctx = await browser.newContext({ ...devices["iPhone 13"], defaultBrowserType: undefined, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面（スマホ）：一般来店の行をタップ");
  const tr = page.locator("[data-top-track]");
  await tr.evaluate((el, x) => { el.closest("[data-timeline]").scrollLeft = Math.max(0, x - 140); }, (19 * 60 - ADMIN_OPEN) * PX);
  const bb = await tr.boundingBox();
  await page.touchscreen.tap(bb.x + (19 * 60 - ADMIN_OPEN) * PX + 7, bb.y + bb.height - 8);
  await page.waitForTimeout(500);
  check("スマホでタップすると、その時刻（19:00）の来店予定のフォームが開く（切り替えもある）",
    await page.getByRole("dialog").getByLabel("来店予定の時刻").inputValue() === String(19 * 60) && await page.getByRole("dialog").getByRole("group", { name: "登録する内容" }).count() === 1);
  await ctx.close();
}
{
  // 一般の予約画面には、一般来店の行も来店予定・不在も出ない
  const seen = [];
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } }, "/", NOW, LESSON_INFO,
    (pg) => pg.on("request", (r) => { if (/\/rest\/v1\/(visits|absences)/.test(r.url())) seen.push(r.url()); }));
  console.log("--- 一般の画面：一般来店は出ない");
  const html = (await page.content()) ?? "";
  check("「一般来店」の行・来店予定・不在・駐車場の台数の数字は出ない", !html.includes("一般来店") && !html.includes("来店予定") && !html.includes("不在") && !html.includes("data-top-row"));
  const p = await pubPoint(page, 1, "13:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(500);
  check("一般の画面は、予約表の表示・予約フォームを開いても visits・absences（来店予定・不在）を一度も読みにいかない", seen.length === 0, seen.join(" "));
  await ctx.close();
}
{
  // 来店予定・不在が読めない（migration 017 の前など）：「一般来店」の行ごと出さない
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url, { shopTables: false });
  console.log("--- 管理画面：一般来店のテーブルがないとき");
  check("行も追加ボタンも出ず、ほかの予約表は今までどおり", await page.locator("[data-top-row]").count() === 0
    && await page.getByRole("button", { name: "来店予定を追加" }).count() === 0 && await page.locator("[data-track]").count() === 5);
  await ctx.close();
}

// ───────── 管理画面：単発の「通常レッスン」の駐車場の台数 ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  const dlg = page.getByRole("dialog");
  console.log("--- 管理画面：単発の通常レッスンの駐車場の台数");
  const openNewAt = async (room, time) => { const p = await trackPoint(page, room, time); await page.mouse.click(p.x, p.y); await page.waitForTimeout(400); };
  await openNewAt(5, "19:00");
  check("区分が「通常レッスン」（初期値）のとき、駐車場の台数の欄が出る", await dlg.getByLabel("予約区分").inputValue() === "lesson" && await dlg.getByLabel("駐車場の台数").count() === 1);
  await dlg.getByLabel("予約区分").selectOption("internal");
  check("ほかの区分（社内利用）では駐車場の欄は出ない", await dlg.getByLabel("駐車場の台数").count() === 0);
  await dlg.getByLabel("予約区分").selectOption("lesson");
  await dlg.getByLabel("利用者名・団体名（必須）").fill("単発 太郎");
  await dlg.getByLabel("駐車場の台数").fill("2");
  let req = page.waitForRequest((r) => /\/rest\/v1\/reservations/.test(r.url()) && r.method() === "POST");
  await dlg.getByRole("button", { name: /で保存/ }).click();
  let body = (await req).postDataJSON();
  check("単発の通常レッスンは台数つきで保存される（区分 lesson・駐車場 2台）。定期レッスンとのつながりは付かない", body.category === "lesson" && body.parking === 2 && body.lesson_id === undefined, JSON.stringify(body).slice(0, 140));
  await page.waitForTimeout(400);

  await openNewAt(5, "19:00");
  await dlg.getByLabel("予約区分").selectOption("lesson");
  await dlg.getByLabel("駐車場の台数").fill("3");
  await dlg.getByLabel("予約区分").selectOption("internal");
  await dlg.getByLabel("利用者名・団体名（必須）").fill("社内 会議");
  req = page.waitForRequest((r) => /\/rest\/v1\/reservations/.test(r.url()) && r.method() === "POST");
  await dlg.getByRole("button", { name: /で保存/ }).click();
  body = (await req).postDataJSON();
  check("区分を通常レッスン以外に変えて保存すると、台数は 0 になる（台数を引きずらない）", body.category === "internal" && body.parking === 0, JSON.stringify(body).slice(0, 120));
  await page.waitForTimeout(400);

  console.log("--- 管理画面：駐車場の上限（9台）を超える入力（警告だけ・保存はできる）");
  // ホール 16:30〜17:30：前後30分を含む 16:00〜18:00 は、すでに最大9台（定期 5台＋4台が重なる）
  await openNewAt(5, "16:30");
  await dlg.getByLabel("利用者名・団体名（必須）").fill("単発 次郎");
  await dlg.getByLabel("駐車場の台数").fill("1");
  await page.waitForTimeout(300);
  check("入力の途中で「駐車場が9台を超えています（最大10台）」と警告する", await dlg.getByText(/駐車場が9台を超えています（最大10台）/).count() >= 1);
  await dlg.getByLabel("駐車場の台数").fill("0");
  await page.waitForTimeout(200);
  check("台数を0にすれば警告は消える", await dlg.getByText(/駐車場が9台を超えています/).count() === 0);
  await dlg.getByLabel("駐車場の台数").fill("1");
  await page.waitForTimeout(200);
  let posted = false;
  page.on("request", (r) => { if (/\/rest\/v1\/reservations/.test(r.url()) && r.method() === "POST") posted = true; });
  await dlg.getByRole("button", { name: /で保存/ }).click();
  await page.waitForTimeout(500);
  check("上限を超えていても、保存できる（送信される。警告だけ）", posted);
  if (await dlg.count()) await closeSheet(page);

  console.log("--- 管理画面：定期レッスンの回の台数は読み取りだけ");
  await page.locator('[data-item="4"]').click();
  await page.waitForTimeout(400);
  check("定期レッスンの1回では、台数の欄は直接は出ず、「駐車場 5台」と「台数を変更…」ボタンが出る（範囲を選んで変える）", await dlg.getByLabel("駐車場の台数").count() === 0 && ((await dlg.textContent()) ?? "").includes("駐車場 5台") && await dlg.getByTestId("change-parking").count() === 1);
  await ctx.close();
}

// ───────── 通信の失敗・遅い通信（本番でしか起きない部分）：画面を固めない・空にしない ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  let dialogs = 0;
  page.on("dialog", (d) => { dialogs++; d.dismiss(); });
  await openAdmin(page, url);
  console.log("--- 管理画面：通信の失敗");

  // 1. 予約表：読み込みに失敗したら、予約を空にせず、予約表を止めて「再読み込み」を出す
  const failRes = (r) => r.request().method() === "GET" ? r.fulfill({ status: 500, json: { code: "XX000", message: "boom" } }) : r.fallback();
  await page.route(/\/rest\/v1\/reservations/, failRes);
  await page.getByRole("button", { name: "次の日" }).click();
  await page.waitForTimeout(500);
  check("予約の読み込みに失敗すると「読み込めませんでした」と再読み込みが出て、予約表（空きに見える枠）は出ない",
    await page.getByTestId("day-load-failed").isVisible() && await page.locator("[data-timeline]").count() === 0);
  check("そのあいだ「新規予約」は押せない", await page.getByRole("button", { name: "新規予約" }).isDisabled());
  await page.unroute(/\/rest\/v1\/reservations/, failRes);
  await page.getByRole("button", { name: "再読み込み" }).click();
  await page.waitForTimeout(500);
  check("「再読み込み」で成功すれば、予約表が戻る", await page.getByTestId("day-load-failed").count() === 0 && await page.locator("[data-timeline]").count() === 1);

  // 2. 予約表の「取り消す」（キャンセルの取り消し）が失敗：alert ではなく画面の中にエラー
  await page.getByRole("button", { name: "今日" }).click();
  await page.waitForTimeout(400);
  const failPatch = (r) => r.request().method() === "PATCH" ? r.fulfill({ status: 403, json: { code: "42501", message: "denied" } }) : r.fallback();
  await page.route(/\/rest\/v1\/reservations/, failPatch);
  await page.getByRole("button", { name: "取り消す" }).first().click();
  await page.waitForTimeout(400);
  check("予約表の「取り消す」が失敗すると、画面の中にポップアップ（alertdialog）が出る（ブラウザの alert は出ない）", await page.getByRole("alertdialog").getByText(/権限|できません|失敗|エラー/).count() >= 1 && dialogs === 0, `dialogs=${dialogs}`);
  await page.getByRole("alertdialog").getByRole("button", { name: "閉じる" }).click();
  await page.waitForTimeout(200);

  // 3. 一覧の状態変更が失敗：同じく画面の中にエラー
  await page.getByRole("button", { name: "一覧・CSV" }).click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "取り消す" }).first().click();
  await page.waitForTimeout(400);
  check("一覧の状態変更が失敗すると、画面の中にポップアップが出る（ブラウザの alert は出ない）", await page.getByRole("alertdialog").getByText(/権限|できません|失敗|エラー/).count() >= 1 && dialogs === 0, `dialogs=${dialogs}`);
  await ctx.close();
}
{
  // 4. 管理者の確認（is_admin）が通信できないとき：「管理者ではありません」ではなく「通信できませんでした」と再試行
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  let hold = true;
  const slowFail = async (r) => { if (hold) { await new Promise((x) => setTimeout(x, 700)); return r.abort("failed"); } return r.fallback(); };
  await page.route(/\/rest\/v1\/rpc\/is_admin/, slowFail);
  await page.reload({ waitUntil: "commit" });
  await page.waitForTimeout(300);
  check("確認の返事を待つあいだは「読み込み中…」が出る（白い画面にしない）", await page.getByRole("status").getByText("読み込み中…").count() === 1 || await page.getByText("読み込み中…").count() === 1);
  await page.getByRole("heading", { name: "通信できませんでした" }).waitFor();
  check("通信エラーのときは「管理者ではありません」とは出さず、「通信できませんでした」と再試行ボタンが出る",
    await page.getByText("管理者ではありません").count() === 0 && await page.getByRole("button", { name: "再試行" }).count() === 1);
  hold = false;
  await page.getByRole("button", { name: "再試行" }).click();
  await page.locator("[data-timeline]").waitFor();
  check("再試行で通信できれば、管理画面に入れる", await page.locator("[data-timeline]").count() === 1);
  await ctx.close();
}


// ───────── 教室の写真・入口から2階までの行き方 ─────────
const PH = (id, room, kind, order, caption) => ({ id, room_id: room, kind, path: `${kind === "guide" ? "guide" : "room-" + room}/p${id}.jpg`, thumb_path: `${kind === "guide" ? "guide" : "room-" + room}/p${id}_t.jpg`, caption, sort_order: order });
const jpegSize = (buf) => { for (let i = 2; i < buf.length;) { if (buf[i] !== 0xff) return null; const m = buf[i + 1]; const len = buf.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xc3) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) }; i += 2 + len; } return null; };
{
  // 一般の画面（スマホ）：教室名をタップ → 写真（スワイプ）・説明・定員・常設楽器
  const { ctx, page } = await open({ ...devices["iPhone 13"], defaultBrowserType: undefined });
  console.log("--- 一般の画面：教室の写真・行き方");
  check("行き方の写真が1枚もなければ、「行き方を見る」リンクは出ない", await page.getByTestId("guide-link").count() === 0);
  await mockPhotos(page, [PH(1, 1, "room", 0, null), PH(2, 1, "room", 1, null), PH(3, 1, "room", 2, null), PH(4, null, "guide", 0, "1. 入口を入って右の階段へ"), PH(5, null, "guide", 1, "2. 階段を上がって正面の扉")]);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  await page.locator('[data-room-name="1"]').click();
  await page.waitForTimeout(500);
  const dlg = page.getByRole("dialog");
  check("教室名をタップすると、写真（3枚）・定員・常設楽器が出る", await dlg.locator("[data-photo]").count() === 3 && ((await dlg.textContent()) ?? "").includes("5人") && ((await dlg.textContent()) ?? "").includes("ドラムセット"));
  check("写真は「1/3」と出て、横にスワイプすると「2/3」に変わる", ((await dlg.getByTestId("photo-count").textContent()) ?? "").trim() === "1/3"
    && await (async () => { await dlg.getByRole("group").evaluate((el) => { el.scrollTo({ left: el.clientWidth }); }); await page.waitForTimeout(500); return ((await dlg.getByTestId("photo-count").textContent()) ?? "").trim() === "2/3"; })());
  check("写真は横幅いっぱいで、画面からはみ出さない", await (async () => { const b = await dlg.locator("[data-photo]").first().boundingBox(); return !!b && b.width <= 391 && b.width > 300; })());
  await closeSheet(page);
  await page.locator('[data-room-name="2"]').click();
  await page.waitForTimeout(500);
  check("写真のない教室は「写真はまだありません」。説明・定員は出る", ((await dlg.textContent()) ?? "").includes("写真はまだありません") && ((await dlg.textContent()) ?? "").includes("3人") && ((await dlg.textContent()) ?? "").includes("電子ピアノ"));
  await closeSheet(page);
  await page.getByTestId("guide-link").click();
  await page.waitForTimeout(500);
  check("「入口から2階までの行き方を見る」で、写真と説明文（1. 入口を入って右の階段へ）が出る", await dlg.locator("[data-photo]").count() === 2 && ((await dlg.getByTestId("photo-caption").textContent()) ?? "").includes("1. 入口を入って右の階段へ"));
  await dlg.getByRole("group").evaluate((el) => { el.scrollTo({ left: el.clientWidth }); });
  await page.waitForTimeout(500);
  check("スワイプすると、次の写真の説明文に変わる", ((await dlg.getByTestId("photo-caption").textContent()) ?? "").includes("2. 階段を上がって正面の扉"));
  await closeSheet(page);
  // 予約フォームの中にも行き方のリンク
  const pp = await pubPoint(page, 1, "14:00");
  await page.mouse.click(pp.x, pp.y);
  await page.waitForTimeout(500);
  check("予約フォームの中にも「行き方を見る」リンクがあり、押すと行き方の写真が出る（フォームの上に重なる）",
    await page.getByTestId("guide-link-sheet").count() === 1 && await (async () => { await page.getByTestId("guide-link-sheet").click(); await page.waitForTimeout(500); return await page.getByRole("dialog", { name: "入口から2階までの行き方" }).count() === 1; })());
  await ctx.close();
}
{
  // 写真が読み込めないとき：固まらず、再読み込みが出る
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  await mockPhotos(page, [PH(1, 1, "room", 0, null)], { failList: true });
  await page.locator('[data-room-name="1"]').click();
  await page.waitForTimeout(500);
  const dlg = page.getByRole("dialog");
  check("写真の読み込みに失敗しても、教室名・定員などは出て、「写真を読み込めませんでした」と再読み込みが出る",
    ((await dlg.textContent()) ?? "").includes("写真を読み込めませんでした") && await dlg.getByRole("button", { name: "再読み込み" }).count() === 1 && ((await dlg.textContent()) ?? "").includes("ドラムセット"));
  await ctx.close();
}
{
  // 管理画面：予約表の教室名から同じシート、写真の追加・縮小・削除・並べ替え、HEIC などのエラー
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  let st = await mockPhotos(page, [PH(1, 3, "room", 0, "ピアノ側"), PH(2, 3, "room", 1, "入口側")]);
  console.log("--- 管理画面：教室の写真");
  await page.locator('[data-room-name="3"]').click();
  await page.waitForTimeout(500);
  const dlg = page.getByRole("dialog");
  check("予約表の教室名をタップしても、同じシート（写真・定員・常設楽器）が出る", await dlg.locator("[data-photo]").count() === 2 && ((await dlg.textContent()) ?? "").includes("アップライトピアノ"));
  await closeSheet(page);

  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "編集" }).nth(2).click();   // L-1（3番目の部屋）
  await page.waitForTimeout(400);
  const pm = page.getByTestId("photo-manager");
  check("教室の編集に「写真」の管理が出る（2/8枚）", await pm.count() === 1 && ((await pm.textContent()) ?? "").includes("2/8枚") && await pm.locator("[data-photo-row]").count() === 2);
  check("写真の選択は JPEG・PNG・WebP だけ（iPhone の写真ライブラリから選ぶと自動で JPEG になる）", (await pm.getByLabel("写真を選ぶ").getAttribute("accept")) === "image/jpeg,image/png,image/webp");
  // 4000×3000 の大きな写真を選ぶ → 縮小されてアップロード
  const big = Buffer.from(await page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 4000; c.height = 3000;
    const x = c.getContext("2d"); const g = x.createLinearGradient(0, 0, 4000, 3000); g.addColorStop(0, "#c33"); g.addColorStop(1, "#33c"); x.fillStyle = g; x.fillRect(0, 0, 4000, 3000);
    return c.toDataURL("image/jpeg", 0.95).split(",")[1];
  }), "base64");
  await pm.getByLabel("写真を選ぶ").setInputFiles({ name: "big.jpg", mimeType: "image/jpeg", buffer: big });
  await page.waitForTimeout(1200);
  const [fullBuf, thumbBuf] = st.bodies;
  const soi = (b) => b ? b.subarray(b.indexOf(Buffer.from([0xff, 0xd8]))) : null;   // アップロードは multipart：JPEG の本体だけ取り出す
  const fs = fullBuf ? jpegSize(soi(fullBuf)) : null, ts = thumbBuf ? jpegSize(soi(thumbBuf)) : null;
  check("大きな写真（4000×3000・" + Math.round(big.length / 1024) + "KB）は、長辺1600px・2MB以下に縮小されて保存される（一覧用は長辺480px）",
    !!fs && Math.max(fs.w, fs.h) === 1600 && fullBuf.length <= 2 * 1024 * 1024 && !!ts && Math.max(ts.w, ts.h) === 480, `${fs?.w}x${fs?.h} ${fullBuf?.length}B / ${ts?.w}x${ts?.h}`);
  check("その教室の置き場（room-3/）に2つ（本体と一覧用）置かれ、一覧に kind=room・room_id=3 で加わる",
    st.uploads.length === 2 && st.uploads.every((p) => p.startsWith("room-3/") && p.endsWith(".jpg")) && st.inserted[0]?.kind === "room" && st.inserted[0]?.room_id === 3 && st.inserted[0]?.sort_order === 2, JSON.stringify([st.uploads, st.inserted[0]]).slice(0, 200));
  check("追加した写真が一覧に出る（3/8枚）", ((await pm.textContent()) ?? "").includes("3/8枚") && await pm.locator("[data-photo-row]").count() === 3);

  // 読めない形式
  const before = st.uploads.length;
  await pm.getByLabel("写真を選ぶ").setInputFiles({ name: "IMG_0001.HEIC", mimeType: "image/heic", buffer: Buffer.from("heic") });
  await page.waitForTimeout(500);
  check("HEIC の写真は、アップロードせずにわかりやすいエラー（iPhone では写真ライブラリから選ぶ）が出る",
    ((await pm.textContent()) ?? "").includes("HEIC") && ((await pm.textContent()) ?? "").includes("写真ライブラリ") && st.uploads.length === before);
  await pm.getByLabel("写真を選ぶ").setInputFiles({ name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not an image") });
  await page.waitForTimeout(500);
  check("壊れた写真（読めない画像）も、アップロードせずにエラーが出る", ((await pm.textContent()) ?? "").includes("使えません") && st.uploads.length === before);
  // サーバーが拒否（大きすぎる等）
  st = await mockPhotos(page, st.rows, { failUpload: true });
  await pm.getByLabel("写真を選ぶ").setInputFiles({ name: "big.jpg", mimeType: "image/jpeg", buffer: big });
  await page.waitForTimeout(1200);
  check("保存に失敗したときは、画面の中に理由（大きすぎます）が出て、一覧には加わらない", ((await pm.textContent()) ?? "").includes("大きすぎます") && st.rows.length === 3);
  st = await mockPhotos(page, st.rows);

  // 説明・並べ替え・削除
  await pm.getByLabel("1枚目の説明").fill("グランド側から");
  await pm.getByLabel("1枚目の説明").blur();
  await page.waitForTimeout(300);
  check("説明文を直すと保存される", st.rows.find((x) => x.id === 1)?.caption === "グランド側から");
  await pm.getByRole("button", { name: "1枚目を後ろへ" }).click();
  await page.waitForTimeout(500);
  check("「↓」で並べ替えると、並び順が入れ替わる（2枚目が先頭になる）", [...st.rows].sort((a, b) => a.sort_order - b.sort_order)[0]?.id === 2);
  page.once("dialog", (d) => d.accept());
  await pm.getByRole("button", { name: "削除" }).first().click();
  await page.waitForTimeout(600);
  check("削除すると、ファイル（本体と一覧用）が先に消え、そのあと一覧の行が消える", st.removed.length === 2 && st.removed.every((p) => p.startsWith("room-3/")) && st.rows.length === 2);

  // 8枚で追加できない
  st = await mockPhotos(page, Array.from({ length: 8 }, (_, i) => PH(10 + i, 3, "room", i, null)));
  await page.getByRole("button", { name: "やめる" }).click();
  await page.getByRole("button", { name: "編集" }).nth(2).click();
  await page.waitForTimeout(500);
  check("8枚あると「写真を追加」は押せない（8/8枚）", await page.getByTestId("photo-manager").getByRole("button", { name: "写真を追加" }).isDisabled() && ((await page.getByTestId("photo-manager").textContent()) ?? "").includes("8/8枚"));

  // 行き方の写真（設定）
  st = await mockPhotos(page, []);
  await page.getByRole("button", { name: "行き方の写真", exact: true }).click();
  await page.waitForTimeout(400);
  await page.getByTestId("photo-manager").getByLabel("写真を選ぶ").setInputFiles({ name: "a.jpg", mimeType: "image/jpeg", buffer: big });
  await page.waitForTimeout(1200);
  check("行き方の写真も同じ仕組みで追加できる（guide/ に置かれ、kind=guide・教室なし）", st.uploads.length === 2 && st.uploads.every((p) => p.startsWith("guide/")) && st.inserted[0]?.kind === "guide" && st.inserted[0]?.room_id === null, JSON.stringify(st.inserted[0]));
  await ctx.close();
}


// ───────── ロゴ：ヘッダー・タブのアイコン・共有画像・完了画面の鳥（動きを減らす設定） ─────────
{
  const { ctx, page } = await open({ ...devices["iPhone 13"], defaultBrowserType: undefined });
  console.log("--- 一般の画面：ロゴ");
  const lg = page.getByTestId("logo");
  const ls = await lg.evaluate((el) => ({ ok: el.complete && el.naturalWidth > 0, w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }));
  check("ヘッダーにロゴが小さく出る（44px 角・読み込み済み）", ls.ok && Math.round(ls.w) === 44 && Math.round(ls.h) === 44, JSON.stringify(ls));
  check("ロゴを入れても、画面は横にはみ出さず、ヘッダーのタイトルは残っている", !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) && (await page.locator("h1").textContent())?.includes("練習室・教室の予約"));
  const meta = await page.evaluate(() => ({
    icon: [...document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')].map((l) => l.getAttribute("href")),
    og: document.querySelector('meta[property="og:image"]')?.getAttribute("content") ?? "",
    tw: document.querySelector('meta[name="twitter:card"]')?.getAttribute("content") ?? "",
  }));
  check("タブのアイコン（icon）とホーム画面のアイコン（apple-touch-icon）が設定されている", meta.icon.some((h) => /icon/.test(h)) && meta.icon.length >= 2, meta.icon.join(" "));
  check("共有したときの画像（og:image）が設定されている（LINE などで使われる）", /opengraph-image/.test(meta.og), meta.og);
  const { statSync } = await import("node:fs");
  const sz = (f) => statSync(new URL(`../${f}`, import.meta.url)).size;
  check("画像は軽い：ヘッダーのロゴ 20KB 以下・鳥 40KB 以下・タブのアイコン 30KB 以下・共有画像 150KB 以下（元のロゴは約1.2MBのまま画面には使わない）",
    sz("public/brand/logo-header.png") <= 20_000 && sz("public/brand/bird.png") <= 40_000 && sz("app/icon.png") <= 30_000 && sz("app/opengraph-image.png") <= 150_000,
    ["public/brand/logo-header.png", "public/brand/bird.png", "app/icon.png", "app/opengraph-image.png"].map((f) => sz(f)).join("/"));
  await ctx.close();
}
{
  // 動きを減らす設定：鳥は止まる（予約内容は同じように出る）
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 }, reducedMotion: "reduce" });
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  await page.getByRole("dialog").getByPlaceholder("十字 太郎").fill("テスト 花子");
  await page.getByRole("dialog").getByRole("button", { name: /で予約する/ }).click();
  await page.waitForTimeout(500);
  const name = await page.getByTestId("done-bird").evaluate((el) => getComputedStyle(el).animationName);
  check("「動きを減らす」設定のときは、鳥のアニメーションは止まる（鳥は静止して表示される）", name === "none" && await page.getByRole("dialog").getByText("予約が完了しました").count() === 1, name);
  await ctx.close();
}


// ───────── 連絡先（任意）とこの端末に覚える ─────────
{
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  console.log("--- 一般の画面：連絡先・この端末に覚える");
  const posts = [];
  page.on("request", (r) => { if (r.method() !== "GET") posts.push({ url: r.url(), body: r.postData() ?? "" }); });
  const dlg = page.getByRole("dialog");
  const openForm = async (time) => { const p = await pubPoint(page, 1, time); await page.mouse.click(p.x, p.y); await page.waitForTimeout(400); };
  await openForm("14:00");
  const ci = dlg.getByLabel(/連絡先/);
  check("予約フォームに「連絡先」の欄があり、説明は「お店からのご連絡用（電話番号、または、公式LINEの友だちならLINEの名前）。お店の人だけが見られます。」",
    await ci.count() === 1 && ((await dlg.locator("#contact-hint").textContent()) ?? "").trim() === "お店からのご連絡用（電話番号、または、公式LINEの友だちならLINEの名前）。お店の人だけが見られます。" && (await ci.getAttribute("maxlength")) === "100");
  check("ブラウザの自動入力が効くように、名前は autocomplete=name、連絡先は autocomplete=tel", (await dlg.getByPlaceholder("十字 太郎").getAttribute("autocomplete")) === "name" && (await ci.getAttribute("autocomplete")) === "tel");
  const rm = dlg.getByTestId("remember");
  check("「この端末に覚える」のチェックがある（初期はオン）", await rm.isChecked());
  // 連絡先なしでも予約できる
  let req = page.waitForRequest((r) => /rpc\/create_reservation/.test(r.url()));
  await dlg.getByPlaceholder("十字 太郎").fill("連絡 なし");
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  let b = (await req).postDataJSON();
  check("連絡先が空でも予約できる（p_contact は null）", b.p_name === "連絡 なし" && b.p_contact === null, JSON.stringify(b));
  await page.waitForTimeout(400);
  await closeSheet(page);
  // 連絡先つき + 人数
  await openForm("16:00");
  check("前の予約で覚えた名前が、最初から入っている（連絡先は空を覚えた）", await dlg.getByPlaceholder("十字 太郎").inputValue() === "連絡 なし" && await dlg.getByLabel(/連絡先/).inputValue() === "");
  await dlg.getByPlaceholder("十字 太郎").fill("山田 花子");
  await dlg.getByLabel(/連絡先/).fill("090-1234-5678");
  await dlg.getByLabel("人数").selectOption("3");
  req = page.waitForRequest((r) => /rpc\/create_reservation/.test(r.url()));
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  b = (await req).postDataJSON();
  check("連絡先を入れると、p_contact で送られる（前後の空白は除く）", b.p_contact === "090-1234-5678" && b.p_name === "山田 花子" && b.p_people === 3, JSON.stringify(b));
  await page.waitForTimeout(400);
  const stored = await page.evaluate(() => localStorage.getItem("jujido.booking.v1"));
  check("名前・連絡先・人数は、この端末（localStorage）に覚える", !!stored && JSON.parse(stored).name === "山田 花子" && JSON.parse(stored).contact === "090-1234-5678" && JSON.parse(stored).people === 3, stored ?? "なし");
  await closeSheet(page);
  await openForm("19:00");
  check("次に開いたとき、名前・連絡先・人数が最初から入っている", await dlg.getByPlaceholder("十字 太郎").inputValue() === "山田 花子" && await dlg.getByLabel(/連絡先/).inputValue() === "090-1234-5678" && await dlg.getByLabel("人数").inputValue() === "3");
  check("覚えた内容は、予約を送るとき以外はサーバーに送っていない（create_reservation 以外の通信に連絡先は含まれない）",
    posts.filter((x) => !/rpc\/create_reservation/.test(x.url)).every((x) => !x.body.includes("090-1234-5678") && !x.url.includes("090-1234-5678")), posts.map((x) => x.url.split("/").pop()).join(","));
  // チェックを外すと、保存済みのものを消す
  await rm.uncheck();
  check("「この端末に覚える」を外すと、保存済みの内容がすぐ消える", (await page.evaluate(() => localStorage.getItem("jujido.booking.v1"))) === null);
  req = page.waitForRequest((r) => /rpc\/create_reservation/.test(r.url()));
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  await req; await page.waitForTimeout(400);
  check("チェックを外したまま予約すると、覚えない（保存されない）", (await page.evaluate(() => localStorage.getItem("jujido.booking.v1"))) === null);
  await ctx.close();
}
{
  // localStorage が使えない環境でも、エラーにならず、予約できる
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } }, "/", NOW, LESSON_INFO, (pg) => {
    pg.addInitScript(() => { Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } }); });
  });
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  const dlg = page.getByRole("dialog");
  await dlg.getByPlaceholder("十字 太郎").fill("保存 できない");
  const req = page.waitForRequest((r) => /rpc\/create_reservation/.test(r.url()));
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  await req; await page.waitForTimeout(500);
  check("localStorage が使えなくても、フォームは開き、予約でき、完了画面が出る（画面のエラーなし）", await dlg.getByText("予約が完了しました").count() === 1 && errs.length === 0, errs.join(" | "));
  await ctx.close();
}
{
  // 管理画面：予約の詳細に連絡先（管理者だけ）
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  await page.locator('[data-item="1"]').click();
  await page.waitForTimeout(400);
  const ci = page.getByRole("dialog").getByLabel(/連絡先（任意・管理者のみ閲覧）/);
  check("管理画面の予約の詳細に、連絡先が出る（一般の画面で入れた連絡先。100文字まで）", await ci.inputValue() === "090-1234-5678" && (await ci.getAttribute("maxlength")) === "100", await ci.inputValue());
  await ctx.close();
}


// ───────── メール通知・予約の制限（管理画面の設定・知らせ） ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面：メール通知・予約の制限");
  check("メールの記録がなければ、画面の上に知らせは出ない", await page.getByTestId("mail-alert").count() === 0);
  // 上限で止めた・失敗したメールがある → 画面の上に知らせる
  let st = await mockMail(page, { rows: [OB(1, "sent"), OB(2, "throttled", { error: "1時間の上限（20通）を超えたため、メールは送りませんでした" }), OB(3, "failed", { error: "送信先の応答：422 The from address is not verified" })] });
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("[data-timeline]").waitFor();
  const alertText = (await page.getByTestId("mail-alert").textContent()) ?? "";
  check("メール通知を上限で止めた・送信に失敗したときは、画面の上に知らせる（止めた1件・失敗1件）", alertText.includes("上限で止めました") && alertText.includes("1件") && alertText.includes("失敗したものが 1件"), alertText);
  await page.getByTestId("mail-alert").getByRole("button", { name: /通知・予約の制限/ }).click();
  await page.waitForTimeout(500);
  const form = page.getByRole("form", { name: "通知と制限の設定" });
  check("知らせのボタンから、設定の「通知・予約の制限」が開く", await form.count() === 1);
  check("通知はオフ・件名の頭は「[テスト]」・差出人は Resend の既定・上限は1時間20通", !(await form.getByLabel("通知をオンにする").isChecked()) && await form.getByLabel("件名の頭").inputValue() === "[テスト]"
    && (await form.getByLabel("差出人").inputValue()).includes("onboarding@resend.dev") && await form.getByLabel("1時間のメールの上限").inputValue() === "20");
  check("予約の制限：先に取れる日数 60日・同じ接続元から 1時間10件・1日20件", await form.getByLabel("先に取れる日数").inputValue() === "60" && await form.getByLabel("同じ接続元から、1時間に取れる件数").inputValue() === "10" && await form.getByLabel("同じ接続元から、1日に取れる件数").inputValue() === "20");
  const list = page.getByRole("list", { name: "メールの記録の一覧" });
  check("メールの記録に、送信済み・上限で停止・失敗が並び、失敗の理由が出る", await list.locator("li").count() === 3 && ((await list.textContent()) ?? "").includes("送信済み") && ((await list.textContent()) ?? "").includes("上限で停止") && ((await list.textContent()) ?? "").includes("The from address is not verified"));
  check("再送ボタンは、失敗と上限で停止の行にだけある", await list.locator('li[data-status="sent"] button').count() === 0 && await list.locator('li[data-status="failed"] button').count() === 1 && await list.locator('li[data-status="throttled"] button').count() === 1);
  await list.locator('li[data-status="failed"]').getByRole("button", { name: "再送" }).click();
  await page.waitForTimeout(300);
  check("再送を押すと、mail_outbox_retry が呼ばれる", st.rpc.some((x) => x.name === "mail_outbox_retry" && x.body.p_id === 3));
  await page.getByRole("button", { name: "状態を更新" }).click();
  await page.waitForTimeout(300);
  check("「状態を更新」で mail_outbox_sweep が呼ばれる", st.rpc.some((x) => x.name === "mail_outbox_sweep"));
  await page.getByRole("button", { name: "テストメールを送る" }).click();
  await page.waitForTimeout(300);
  check("「テストメールを送る」で mail_send_test が呼ばれ、案内が出る", st.rpc.some((x) => x.name === "mail_send_test") && ((await page.getByRole("form", { name: "通知と制限の設定" }).textContent()) ?? "").includes("テストメールを送る手続きをしました"));
  // 設定の保存
  await form.getByLabel("通知をオンにする").check();
  await form.getByRole("button", { name: "保存" }).click();
  check("宛先と URL がないまま通知をオンにはできない（理由が出る）", ((await form.textContent()) ?? "").includes("宛先と Edge Function の URL を入れてください") && st.patches.length === 0);
  await form.getByLabel("宛先").fill("owner@example.test");
  await form.getByLabel("Edge Function の URL").fill("http://insecure.example/x");
  await form.getByRole("button", { name: "保存" }).click();
  check("URL は https:// 以外は保存できない", ((await form.textContent()) ?? "").includes("https:// で始まる") && st.patches.length === 0);
  await form.getByLabel("Edge Function の URL").fill("https://abc.supabase.co/functions/v1/notify-reservation");
  await form.getByLabel("先に取れる日数").fill("45");
  const shopPatch = page.waitForRequest((r) => /rest\/v1\/shop_settings/.test(r.url()) && r.method() === "PATCH");
  await form.getByRole("button", { name: "保存" }).click();
  const sp = (await shopPatch).postDataJSON();
  await page.waitForTimeout(300);
  check("保存すると、通知の設定（オン・宛先・URL）が保存される", st.patches.length === 1 && st.patches[0].enabled === true && st.patches[0].to_email === "owner@example.test" && st.patches[0].function_url.startsWith("https://abc.supabase.co/"), JSON.stringify(st.patches[0] ?? {}).slice(0, 160));
  check("予約の制限（先に取れる日数 45・件数）も保存される", sp.max_days_ahead === 45 && sp.ip_limit_hour === 10 && sp.ip_limit_day === 20, JSON.stringify(sp));
  await ctx.close();
}
{
  // 設定が読めない（migration 022 の前）：固まらず、案内と再読み込みが出る
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  await mockMail(page, { failSettings: true });
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("button", { name: "通知・予約の制限", exact: true }).click();
  await page.waitForTimeout(500);
  check("通知の設定が読めないときは、「読み込めませんでした」と再読み込みが出る（画面は固まらない）", ((await page.locator("main").textContent()) ?? "").includes("通知の設定を読み込めませんでした") && await page.getByRole("button", { name: "再読み込み" }).count() === 1);
  // メールのリンク（?date=）から開くと、その日の予約表
  await page.goto(`${url}/admin?date=2026-11-28`, { waitUntil: "networkidle" });
  await page.locator("[data-timeline]").waitFor();
  check("メールのリンク（/admin?date=2026-11-28）から開くと、その日（11月28日）の予約表が出る", ((await page.locator("main").textContent()) ?? "").includes("11月28日"));
  await ctx.close();
}
{
  // 一般の画面：先に取れる日数・接続元の上限に達したとき、理由がそのまま出る
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  await page.route(/\/rest\/v1\/rpc\/create_reservation/, (r) => r.fulfill({ status: 400, json: { code: "P0001", message: "予約できるのは今日から60日先までです" } }));
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  await page.getByRole("dialog").getByPlaceholder("十字 太郎").fill("テスト 花子");
  await page.getByRole("dialog").getByRole("button", { name: /で予約する/ }).click();
  await page.waitForTimeout(400);
  check("先に取れる日数（60日）を超えたときは、その理由が画面に出る（完了画面にはならない）", await page.getByRole("dialog").getByText("予約できるのは今日から60日先までです").count() === 1 && await page.getByRole("dialog").getByText("予約が完了しました").count() === 0);
  await ctx.close();
}


// ───────── 日付の見え方（案1）：大きな日付・7日分の帯・キーボード ─────────
{
  const { ctx, page } = await open({ ...devices["iPhone 13"], defaultBrowserType: undefined }, "/", NOW, LESSON_INFO, (pg) =>
    pg.route(/\/rest\/v1\/business_hours/, (r) => r.fulfill({ json: [{ weekday: 0, open_time: "10:00:00", close_time: "21:00:00", is_closed: true }] })));
  console.log("--- 一般の画面（スマホ）：日付の表示");
  const label = () => page.getByTestId("date-label").textContent();
  const strip = page.getByRole("group", { name: "7日分の帯" });
  check("日付が大きく出る：「11月27日(金)」と「今日」の印", (await label())?.trim() === "11月27日(金)" && ((await page.getByTestId("date-bar").textContent()) ?? "").includes("今日")
    && await page.getByTestId("date-label").evaluate((el) => parseFloat(getComputedStyle(el).fontSize)) >= 22);
  const days = await strip.locator("button").evaluateAll((els) => els.map((e) => ({ d: e.getAttribute("data-date"), p: e.getAttribute("aria-pressed"), t: e.textContent })));
  check("今日から7日分の帯（11/27〜12/3）で、今日が強調（選択中）", days.length === 7 && days[0].d === "2026-11-27" && days[6].d === "2026-12-03" && days[0].p === "true" && days.slice(1).every((x) => x.p === "false"), JSON.stringify(days.map((x) => x.d + x.p)));
  check("定休日（日曜 11/29）には「休」の印が出る", ((await strip.locator('[data-date="2026-11-29"]').textContent()) ?? "").includes("休") && !((await strip.locator('[data-date="2026-11-28"]').textContent()) ?? "").includes("休"));
  check("画面全体が横にはみ出さない（7日分の帯がスマホの幅に収まる）", !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  check("スマホ（マウスのない環境）では、キーボードの案内は出ない", !(await page.getByText("← → キーで前の日").isVisible()));
  await strip.locator('[data-date="2026-11-29"]').click();
  await page.waitForTimeout(300);
  check("帯の日付を押すと、その日（11月29日(日)・定休日）に移る", (await label())?.trim() === "11月29日(日)" && ((await page.getByTestId("date-bar").textContent()) ?? "").includes("定休日")
    && (await strip.locator('[data-date="2026-11-29"]').getAttribute("aria-pressed")) === "true");
  await page.getByRole("button", { name: "今日", exact: true }).click();
  await page.waitForTimeout(200);
  check("今日に戻ると、前の日は押せない（過去は選べない）", (await label())?.trim() === "11月27日(金)" && await page.getByRole("button", { name: "前の日" }).isDisabled());
  for (let i = 0; i < 7; i++) await page.getByRole("button", { name: "次の日" }).click();
  await page.waitForTimeout(300);
  const d2 = await strip.locator("button").evaluateAll((els) => els.map((e) => e.getAttribute("data-date")));
  check("1週間より先（12/4）へ進むと、帯がずれて、選んだ日が真ん中に来る（12/1〜12/7）", (await label())?.trim() === "12月4日(金)" && d2[0] === "2026-12-01" && d2[3] === "2026-12-04" && (await strip.locator('[data-date="2026-12-04"]').getAttribute("aria-pressed")) === "true", d2.join(","));
  await ctx.close();
}
{
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  console.log("--- 一般の画面（PC）：キーボードで日を移動");
  const label = async () => ((await page.getByTestId("date-label").textContent()) ?? "").trim();
  check("PC では「← → キーで前の日・次の日、T で今日」の案内が出る", await page.getByText("← → キーで前の日").isVisible());
  await page.keyboard.press("ArrowRight");
  check("→ キーで次の日（11月28日(土)）", (await label()) === "11月28日(土)");
  await page.keyboard.press("ArrowLeft");
  check("← キーで前の日（11月27日(金)）", (await label()) === "11月27日(金)");
  await page.keyboard.press("ArrowLeft");
  check("今日より前には戻れない（← を押しても 11月27日 のまま）", (await label()) === "11月27日(金)");
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
  await page.keyboard.press("t");
  check("T キーで今日に戻る", (await label()) === "11月27日(金)");
  await page.getByLabel("日付").focus();
  await page.keyboard.press("ArrowRight");
  check("日付の入力欄を選んでいるときは、矢印キーで日を移さない（入力欄の操作を邪魔しない）", (await label()) === "11月27日(金)");
  await page.getByLabel("日付").blur();
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(200);
  check("予約フォームが開いているときも、矢印キーでは日を移さない", (await label()) === "11月27日(金)");
  await ctx.close();
}
{
  // 管理画面：過去の日も開ける。帯の日付に予約の件数が出る
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面：日付の表示");
  const strip = page.getByRole("group", { name: "7日分の帯" });
  const label = async () => ((await page.getByTestId("date-label").textContent()) ?? "").trim();
  await page.waitForTimeout(400);
  check("日付が大きく出て、帯の今日の下に予約の件数（7件）が出る。ほかの日は件数なし", (await label()) === "11月27日(金)" && ((await strip.locator('[data-date="2026-11-27"]').textContent()) ?? "").includes("7件") && !((await strip.locator('[data-date="2026-11-28"]').textContent()) ?? "").includes("件"),
    (await strip.locator('[data-date="2026-11-27"]').textContent()) ?? "");
  check("上の件数（「7件」）と、帯の件数が同じ", ((await page.locator("main").textContent()) ?? "").includes("7件"));
  await page.getByRole("button", { name: "前の日" }).click();
  await page.waitForTimeout(400);
  const d = await strip.locator("button").evaluateAll((els) => els.map((e) => e.getAttribute("data-date")));
  check("管理画面は過去の日も開ける（11/26）。帯は11/26が真ん中になる（11/23〜11/29）", (await label()) === "11月26日(木)" && d[0] === "2026-11-23" && d[3] === "2026-11-26" && !(await page.getByRole("button", { name: "前の日" }).isDisabled()), d.join(","));
  await page.keyboard.press("t");
  await page.waitForTimeout(300);
  check("T キーで今日に戻る（管理画面）", (await label()) === "11月27日(金)");
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(300);
  check("→ キーで次の日（11月28日(土)）。帯の選択も移る", (await label()) === "11月28日(土)" && (await strip.locator('[data-date="2026-11-28"]').getAttribute("aria-pressed")) === "true");
  await ctx.close();
}


// ───────── 日付の見え方（案2）：両端を引っぱって前の日・次の日（スライド・日付の表示つき） ─────────
{
  const { ctx, page } = await open({ ...devices["iPhone 13"], defaultBrowserType: undefined });
  console.log("--- 一般の画面（スマホ）：端を引っぱって日を切り替える");
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pt) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: pt.x, y: pt.y }] });
  const box = page.locator("[data-timeline]");
  const label = async () => ((await page.getByTestId("date-label").textContent()) ?? "").trim();
  const toEnd = () => box.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  const toStart = () => box.evaluate((el) => { el.scrollLeft = 0; });
  const rightPt = async () => { const b = await box.boundingBox(); return { x: b.x + b.width - 60, y: b.y + 80 }; };
  const leftPt = async () => { const b = await box.boundingBox(); return { x: b.x + 60, y: b.y + 80 }; };
  const drag = async (from, dx, dy = 0, { hold = false } = {}) => {
    await touch("touchStart", from);
    for (let i = 1; i <= 10; i++) { await touch("touchMove", { x: from.x - (dx * i) / 10, y: from.y + (dy * i) / 10 }); await page.waitForTimeout(16); }
    if (!hold) { await touch("touchEnd"); await page.waitForTimeout(450); }
  };
  const ind = (d) => page.getByTestId(`pull-${d}`);
  await toEnd(); await page.waitForTimeout(200);
  let p = await rightPt();
  await drag(p, 30, 0, { hold: true });
  check("少し（30px）引っぱっただけでは、何も出ない（出始めるのは 40px から）", await ind("next").count() === 0);
  await touch("touchEnd"); await page.waitForTimeout(300);
  await drag(p, 70, 0, { hold: true });
  check("70px 引っぱると、端に「→ 次の日 11/28」が出る（まだ「離すと切り替え」ではない）", await ind("next").count() === 1 && ((await ind("next").textContent()) ?? "").includes("11/28") && !((await ind("next").textContent()) ?? "").includes("離すと切り替え"));
  await touch("touchEnd"); await page.waitForTimeout(400);
  check("離しても、日は変わらず、表示も消える", (await label()) === "11月27日(金)" && await ind("next").count() === 0);
  await toEnd(); p = await rightPt();
  await drag(p, 105);
  check("画面の幅の3割（390px の画面で 117px）に届かない 105px では、離しても切り替わらない", (await label()) === "11月27日(金)");
  await toEnd(); p = await rightPt();
  await drag(p, 130, 0, { hold: true });
  check("130px まで引っぱると「離すと切り替え」に変わる", ((await ind("next").textContent().catch(() => "")) ?? "").includes("離すと切り替え"));
  await touch("touchEnd");
  await page.waitForTimeout(80);
  const cls = await box.getAttribute("class");
  const anim = await box.evaluate((el) => ({ n: getComputedStyle(el).animationName, d: getComputedStyle(el).animationDuration }));
  check("離すと次の日（11月28日(土)）に切り替わり、予約表が右から0.3秒でスライドして入る。予約フォームは開かない", (await label()) === "11月28日(土)" && (cls ?? "").includes("animate-slide-from-right") && anim.n === "slide-from-right" && anim.d === "0.3s" && await page.locator('[role="dialog"]').count() === 0, JSON.stringify(anim));
  const toast = page.getByTestId("day-toast");
  check("切り替えた直後に、上に「11月28日（土）」が出る", await toast.count() === 1 && ((await toast.textContent()) ?? "").trim() === "11月28日（土）");
  await page.waitForTimeout(1400);
  check("日付の表示は1秒ほどで消え、スライドの印も外れる", await toast.count() === 0 && !((await box.getAttribute("class")) ?? "").includes("animate-slide"));

  // 前の日：左端で右へ引っぱる（今日より前には戻れない）
  await toStart(); await page.waitForTimeout(200);
  p = await leftPt();
  await drag(p, -70, 0, { hold: true });
  check("左端で右へ70px 引っぱると、端に「← 前の日 11/27」が出る", await ind("prev").count() === 1 && ((await ind("prev").textContent()) ?? "").includes("11/27"));
  await touch("touchEnd"); await page.waitForTimeout(400);
  check("離しても、日は変わらない（量が足りない）", (await label()) === "11月28日(土)");
  await drag({ x: 12, y: p.y }, -150);
  check("画面の左端から 24px 以内で始まった動きは無視する（iPhone の戻るジェスチャー用）。日は変わらない", (await label()) === "11月28日(土)" && await ind("prev").count() === 0);
  await toStart(); p = await leftPt();
  await drag(p, -130, 0, { hold: true });
  await touch("touchEnd");
  await page.waitForTimeout(80);
  check("左端で右へ130px 引っぱって離すと、前の日（11月27日(金)）に切り替わる", (await label()) === "11月27日(金)");
  const t2 = page.getByTestId("day-toast");
  check("左から0.3秒でスライドして入り、上に「11月27日（金）」が出る", await t2.count() === 1 && ((await t2.textContent()) ?? "").trim() === "11月27日（金）" && ((await box.getAttribute("class")) ?? "").includes("animate-slide-from-left"));
  await page.waitForTimeout(1400);
  // 今日より前には戻れない
  await toStart(); await page.waitForTimeout(200); p = await leftPt();
  await drag(p, -150, 0, { hold: true });
  check("今日（11/27）では、前の日への引っぱりは出ず、離しても変わらない（今日より前には戻れない）", await ind("prev").count() === 0);
  await touch("touchEnd"); await page.waitForTimeout(400);
  check("（今日のまま）", (await label()) === "11月27日(金)");
  // 右端でも、画面の右端から 24px 以内で始まった動きは無視する
  await toEnd(); await page.waitForTimeout(200);
  const bb = await box.boundingBox();
  await drag({ x: bb.x + bb.width - 10, y: bb.y + 80 }, 150);
  check("画面の右端から 24px 以内で始まった動きも無視する", (await label()) === "11月27日(金)");

  // 誤作動を防ぐ条件（今までどおり）
  await box.evaluate((el) => { el.scrollLeft = el.scrollWidth - el.clientWidth - 150; });
  await page.waitForTimeout(200);
  p = await rightPt();
  await drag(p, 320);
  check("途中から送って右端に着いたとき（指を置いたときは端ではなかった）は、日を切り替えない", (await label()) === "11月27日(金)" && await box.evaluate((el) => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1));
  await toEnd(); p = await rightPt();
  await drag(p, 150, 150);
  check("縦の動きが大きい（斜め）ときは、切り替えない", (await label()) === "11月27日(金)");
  await drag({ x: p.x - 200, y: p.y }, -150);
  check("右端で、右へ戻す動きでは、切り替えない", (await label()) === "11月27日(金)");
  await toStart(); p = await leftPt();
  await drag(p, 200);
  check("端でないところから横になぞると、予約表がスクロールするだけで、日は変わらない", (await label()) === "11月27日(金)" && await box.evaluate((el) => el.scrollLeft) > 50);
  await ctx.close();
}
{
  // PC（マウス）：引っぱりはない。範囲選択のドラッグ（マウス）とぶつからない
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  const box = page.locator("[data-timeline]");
  await box.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  const b = await box.boundingBox();
  await page.mouse.move(b.x + b.width - 40, b.y + 80); await page.mouse.down();
  await page.mouse.move(b.x + b.width - 300, b.y + 80, { steps: 8 }); await page.mouse.up();
  await page.waitForTimeout(300);
  check("PC のマウスのドラッグでは、次の日に切り替わらない", ((await page.getByTestId("date-label").textContent()) ?? "").trim() === "11月27日(金)" && await page.getByTestId("pull-next").count() === 0);
  await ctx.close();
}
{
  // 「動きを減らす」設定：スライドしない（日付の表示は出す）
  const { ctx, page } = await open({ ...devices["iPhone 13"], defaultBrowserType: undefined, reducedMotion: "reduce" });
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pt) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: pt.x, y: pt.y }] });
  const box = page.locator("[data-timeline]");
  await box.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  await page.waitForTimeout(200);
  const b = await box.boundingBox(); const from = { x: b.x + b.width - 60, y: b.y + 80 };
  await touch("touchStart", from);
  for (let i = 1; i <= 10; i++) { await touch("touchMove", { x: from.x - i * 13, y: from.y }); await page.waitForTimeout(16); }
  await touch("touchEnd");
  await page.waitForTimeout(100);
  const an = await box.evaluate((el) => getComputedStyle(el).animationName);
  check("「動きを減らす」設定のときは、日を切り替えても予約表はスライドしない（日付の表示は出る）", ((await page.getByTestId("date-label").textContent()) ?? "").trim() === "11月28日(土)" && an === "none" && await page.getByTestId("day-toast").count() === 1, an);
  await ctx.close();
}
{
  // 管理画面（スマホ）：同じ引っぱりで次の日・前の日へ（過去の日にも戻れる）
  const ctx = await browser.newContext({ ...devices["iPhone 13"], defaultBrowserType: undefined, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面（スマホ）：端を引っぱって日を切り替える");
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pt) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: pt.x, y: pt.y }] });
  const box = page.locator("[data-timeline]");
  const label = async () => ((await page.getByTestId("date-label").textContent()) ?? "").trim();
  const pullBy = async (edge, dx) => {
    await box.evaluate((el, e) => { el.scrollLeft = e === "end" ? el.scrollWidth : 0; }, edge);
    await page.waitForTimeout(200);
    const b = await box.boundingBox();
    const from = { x: b.x + (edge === "end" ? b.width - 60 : 60), y: b.y + 130 };
    await touch("touchStart", from);
    for (let i = 1; i <= 10; i++) { await touch("touchMove", { x: from.x + (dx * i) / 10, y: from.y }); await page.waitForTimeout(16); }
    await touch("touchEnd");
    await page.waitForTimeout(600);
  };
  await pullBy("end", -130);
  check("管理画面でも、右端を引っぱると次の日（11月28日(土)）に切り替わる。予約の編集は開かない", (await label()) === "11月28日(土)" && await page.locator('[role="dialog"]').count() === 0);
  await pullBy("start", 130);
  await pullBy("start", 130);
  check("左端で右へ引っぱると前の日へ戻れる。管理画面は過去の日（11月26日(木)）にも戻れる", (await label()) === "11月26日(木)");
  await ctx.close();
}


// ───────── 定期レッスン：プランは任意・会場費の請求へ直接移動 ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面：定期レッスンの編集（プランは任意・この月の会場費）");
  await page.getByRole("button", { name: "定期レッスン", exact: true }).click();
  await page.waitForTimeout(500);
  const dlg = page.getByRole("dialog");
  // プランなし・月謝なし・会場費だけで登録できる
  await page.getByRole("button", { name: "定期レッスンを登録", exact: true }).click();
  await page.waitForTimeout(400);
  await dlg.getByLabel("生徒名（必須）").fill("会場費 だけ");
  await dlg.getByLabel("会場費（円）").fill("3700");
  const req = page.waitForRequest((r) => /rpc\/create_lesson/.test(r.url()));
  await dlg.getByRole("button", { name: "1年分を確認" }).click();
  const f = (await req).postDataJSON().p_fields;
  check("プランも月謝も入れず、会場費（3,700円）だけで、1年分の確認に進める（plan_count・monthly_fee は null）", f.plan_count === null && f.monthly_fee === null && f.venue_fee === 3700, JSON.stringify(f));
  await closeSheet(page);
  // 編集画面から、その月の会場費の請求へ
  const items = page.getByRole("list", { name: "定期レッスン一覧" }).locator("li");
  await items.nth(0).locator("button").click();
  await page.waitForTimeout(400);
  check("編集画面に「この月（11月）の会場費を直す」ボタンがある", await dlg.getByRole("button", { name: "この月（11月）の会場費を直す" }).count() === 1);
  await dlg.getByRole("button", { name: "この月（11月）の会場費を直す" }).click();
  await page.waitForTimeout(700);
  check("押すと、売上 → 会場費（定期レッスン）の11月の請求が開く（編集画面は閉じる）", await page.locator('[role="dialog"]').count() === 0
    && (await page.getByRole("button", { name: "会場費（定期レッスン）", exact: true }).getAttribute("aria-pressed")) === "true" && ((await page.locator("main").textContent()) ?? "").includes("山本 花"));
  await ctx.close();
}


// ───────── 予約ブロックをマウスで動かして、定期レッスンの1回を臨時変更する ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  const moves = [];
  page.on("request", (r) => { if (/rpc\/(move|unmove)_lesson_session/.test(r.url())) moves.push({ name: /rpc\/(\w+)/.exec(r.url())[1], body: r.postDataJSON() }); });
  await openAdmin(page, url);
  console.log("--- 管理画面（PC）：マウスで動かして臨時変更");
  const center = async (sel) => { const b = await page.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const rowY = async (room) => { const b = await page.locator(`[data-track="${room}"]`).boundingBox(); return b.y + b.height / 2; };
  const PXM = 20 / 15;
  const drag = async (from, to, { hold = false } = {}) => {
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(from.x + 12, from.y, { steps: 2 });
    await page.mouse.move(to.x, to.y, { steps: 10 });
    if (!hold) { await page.mouse.up(); await page.waitForTimeout(400); }
  };
  const ghost = page.getByTestId("move-ghost");
  const dlg = page.getByRole("dialog");
  await page.locator('[data-item="4"][data-movable]').waitFor({ timeout: 5000 }).catch(() => {});
  check("動かせるのは、予定・確定の予約（定期レッスンの回・一般貸出・単発の通常レッスン・メンテナンスなど）。実施済みの回は動かせない",
    await page.locator('[data-item="4"][data-movable]').count() === 1 && await page.locator('[data-item="5"][data-movable]').count() === 0
    && await page.locator('[data-item="6"][data-movable]').count() === 1 && await page.locator('[data-item="1"][data-movable]').count() === 1);

  // 8px 未満は、ふつうのクリック（予約を開く）
  let c4 = await center('[data-item="4"]');
  await page.mouse.move(c4.x, c4.y); await page.mouse.down(); await page.mouse.move(c4.x + 5, c4.y + 2); await page.mouse.up();
  await page.waitForTimeout(400);
  check("8px 未満の動きは、ふつうのクリックとして、予約の編集が開く（動かさない）", await dlg.count() === 1 && await ghost.count() === 0 && moves.length === 0);
  await closeSheet(page);

  // 動かせない回（実施済み）は、つかんでも何も起きない
  const c5 = await center('[data-item="5"]');
  await page.mouse.move(c5.x, c5.y); await page.mouse.down(); await page.mouse.move(c5.x + 120, c5.y + 80, { steps: 8 });
  check("実施済みの回は、ドラッグしても影が出ない", await ghost.count() === 0);
  await page.mouse.up(); await page.waitForTimeout(300);
  await closeSheet(page);

  // L-1 の 16:00〜17:00 を、ホールの 18:00〜19:00 へ（置ける場所）
  c4 = await center('[data-item="4"]');
  const toHall = { x: c4.x + 120 * PXM, y: await rowY(5) };
  await drag(c4, toHall, { hold: true });
  const gt = (await ghost.textContent()) ?? "";
  check("ドラッグ中、移動先（ホール）に、15分刻みの影（18:00-19:00）が出る。置ける場所なので赤くない。元の予約は薄くなる",
    await page.locator('[data-track="5"] [data-testid="move-ghost"]').count() === 1 && gt.includes("18:00-19:00") && (await ghost.getAttribute("data-bad")) === null
    && Number(await page.locator('[data-item="4"]').evaluate((el) => getComputedStyle(el).opacity)) < 0.6, gt);
  await page.mouse.up();
  await page.waitForTimeout(400);
  const ct = (await page.getByTestId("move-confirm").textContent()) ?? "";
  check("離すと確認が出る（予約の編集は開かない）：「生徒 12のレッスンを、11月27日（金） 16:00〜17:00 L-1 から、18:00〜19:00 ホール に変更しますか？元の枠は一般貸出に開放されます。」",
    ct.includes("生徒 12のレッスンを、11月27日（金） 16:00〜17:00 L-1 から、18:00〜19:00 ホール に変更しますか？元の枠は一般貸出に開放されます。")
    && await dlg.getByRole("button", { name: "変更する" }).count() === 1 && await dlg.getByRole("button", { name: "やめる" }).count() === 1 && await ghost.count() === 0, ct);
  await dlg.getByRole("button", { name: "やめる" }).click();
  await page.waitForTimeout(400);
  check("「やめる」で元のまま（影も確認も消え、サーバーには何も送らない）", await dlg.count() === 0 && moves.length === 0);

  // 変更する → move_lesson_session
  c4 = await center('[data-item="4"]');
  await drag(c4, { x: c4.x + 120 * PXM, y: await rowY(5) });
  await dlg.getByRole("button", { name: "変更する" }).click();
  await page.waitForTimeout(500);
  const mv = moves.find((x) => x.name === "move_lesson_session");
  check("「変更する」で move_lesson_session が呼ばれる（予約4・18:00〜19:00・ホール）", !!mv && mv.body.p_reservation === 4 && mv.body.p_start === t("18:00") && mv.body.p_end === t("19:00") && mv.body.p_room === 5, JSON.stringify(mv?.body));
  const un = page.getByTestId("move-undo");
  check("変更したあと、「元に戻す」が出る", await un.count() === 1 && ((await un.textContent()) ?? "").includes("元に戻す"));
  await un.getByRole("button", { name: "元に戻す" }).click();
  await page.waitForTimeout(400);
  const ub = moves.find((x) => x.name === "unmove_lesson_session");
  check("「元に戻す」で unmove_lesson_session が呼ばれる（予約4）。表示は消える", !!ub && ub.body.p_reservation === 4 && await un.count() === 0, JSON.stringify(ub?.body));
  // 「元に戻す」は数秒で消える
  c4 = await center('[data-item="4"]');
  await drag(c4, { x: c4.x + 60 * PXM, y: c4.y });
  await dlg.getByRole("button", { name: "変更する" }).click();
  await page.waitForTimeout(500);
  check("もう一度変更すると「元に戻す」が出て、数秒（8秒）たつと消える", await un.count() === 1 && await (async () => { await page.waitForTimeout(8300); return await un.count() === 0; })());

  // 置けない場所は赤い：ほかの予約（練習室A 17:15〜18:45）・予約不可（20:00〜21:00）
  c4 = await center('[data-item="4"]');
  await drag(c4, { x: c4.x + 75 * PXM, y: await rowY(1) }, { hold: true });
  check("ほかの予約（練習室A 17:15〜18:45）に重なる場所は、影が赤くなる（置けない可能性）", (await ghost.getAttribute("data-bad")) === "true" && ((await ghost.textContent()) ?? "").includes("置けない可能性"));
  await page.mouse.move(c4.x + 240 * PXM, await rowY(5), { steps: 8 });
  check("予約不可の時間（20:00〜）にかかる場所も、赤くなる", (await ghost.getAttribute("data-bad")) === "true", (await ghost.textContent()) ?? "");
  await page.mouse.move(c4.x + 120 * PXM, await rowY(5), { steps: 8 });
  check("置ける場所に戻すと、赤が消える", (await ghost.getAttribute("data-bad")) === null);
  // Esc でキャンセル
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.waitForTimeout(400);
  check("Esc でドラッグをキャンセルできる（影が消え、確認も予約の編集も出ない。サーバーには送らない）", await ghost.count() === 0 && await dlg.count() === 0 && moves.filter((x) => x.name === "move_lesson_session").length === 2);
  // 赤い場所に置いても、確認は出る（最終の判定はサーバー）。サーバーが断ったら、理由が出る
  await page.route(/\/rest\/v1\/rpc\/move_lesson_session/, (r) => r.fulfill({ status: 409, json: { code: "23P01", message: "conflicting key value violates exclusion constraint" } }));
  await drag(c4, { x: c4.x + 75 * PXM, y: await rowY(1) });
  check("赤い場所に置いても確認が出て、「サーバーが最終の判定をします」と書いてある", ((await page.getByTestId("move-confirm").textContent()) ?? "").includes("サーバーが最終の判定をします"));
  await dlg.getByRole("button", { name: "変更する" }).click();
  await page.waitForTimeout(500);
  check("サーバーが断ったときは、確認は閉じ、「元に戻す」は出ない", await dlg.getByRole("button", { name: "変更する" }).count() === 0 && await page.getByTestId("move-undo").count() === 0);
  const ad = page.getByRole("alertdialog");
  check("臨時変更を断られたとき：画面の真ん中にポップアップ（alertdialog）が出る。見出しは「臨時変更できませんでした」、理由つき、押すまで消えない", await ad.count() === 1 && ((await ad.getByRole("heading").textContent()) ?? "") === "臨時変更できませんでした" && ((await ad.textContent()) ?? "").includes("定期レッスンがすでに2件") && ((await ad.textContent()) ?? "").includes("×"), (await ad.textContent().catch(() => "")) ?? "");
  await page.waitForTimeout(1500);
  check("臨時変更を断られたとき：時間がたっても消えない。後ろの操作は止まる（背景が全面を覆う）", await ad.count() === 1 && await page.getByTestId("fail-backdrop").evaluate((e) => { const r = e.getBoundingClientRect(); return r.width >= innerWidth - 1 && r.height >= innerHeight - 1; }));
  await ad.getByRole("button", { name: "閉じる" }).click();
  await page.waitForTimeout(300);
  check("臨時変更を断られたとき：「閉じる」で消える", await ad.count() === 0);
  // Esc でも閉じられる
  await drag(c4, { x: c4.x + 75 * PXM, y: await rowY(1) });
  await dlg.getByRole("button", { name: "変更する" }).click();
  await page.waitForTimeout(500);
  check("もう一度断られると、また出る", await ad.count() === 1);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check("Esc でも閉じられる", await ad.count() === 0);
  await ctx.close();
}
{
  // タッチ（スマホ・タブレット）では、予約ブロックを動かさない（今の臨時変更ボタンのまま）
  const ctx = await browser.newContext({ ...devices["iPad (gen 7)"], defaultBrowserType: undefined, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  let n = 0;
  page.on("request", (r) => { if (/rpc\/move_lesson_session/.test(r.url())) n++; });
  await openAdmin(page, url);
  console.log("--- 管理画面（タブレット）：タッチでは動かさない");
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pt) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: pt.x, y: pt.y }] });
  await page.locator('[data-item="4"]').scrollIntoViewIfNeeded();
  const b = await page.locator('[data-item="4"]').boundingBox();
  const from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await touch("touchStart", from);
  for (let i = 1; i <= 10; i++) { await touch("touchMove", { x: from.x - i * 8, y: from.y + i * 6 }); await page.waitForTimeout(16); }
  check("タッチでなぞっている間、移動先の影は出ない", await page.getByTestId("move-ghost").count() === 0);
  await touch("touchEnd");
  await page.waitForTimeout(500);
  check("タッチでは、確認も出ず、move_lesson_session も呼ばれない", await page.getByTestId("move-confirm").count() === 0 && n === 0);
  await ctx.close();
}


// ───────── 予約ブロックのドラッグ移動：一般貸出などの予約（定期レッスンの回以外） ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  const calls = [];
  page.on("request", (r) => { if (/rest\/v1\/reservations/.test(r.url()) && r.method() === "PATCH") calls.push({ url: decodeURIComponent(r.url()), body: r.postDataJSON() }); if (/rpc\/(move|unmove)_lesson_session/.test(r.url())) calls.push({ rpc: true }); });
  await openAdmin(page, url);
  console.log("--- 管理画面（PC）：一般貸出などの予約をマウスで動かす");
  const center = async (sel) => { const b = await page.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const rowY = async (room) => { const b = await page.locator(`[data-track="${room}"]`).boundingBox(); return b.y + b.height / 2; };
  const PXM = 20 / 15;
  const drag = async (from, to, { hold = false } = {}) => {
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(from.x + 12, from.y, { steps: 2 });
    await page.mouse.move(to.x, to.y, { steps: 10 });
    if (!hold) { await page.mouse.up(); await page.waitForTimeout(500); }
  };
  const dlg = page.getByRole("dialog");
  const ghost = page.getByTestId("move-ghost");
  await page.locator('[data-item="4"][data-movable]').waitFor({ timeout: 5000 }).catch(() => {});
  check("動かせるのは、予定・確定の予約すべて（一般貸出・単発の通常レッスン・メンテナンス・定期レッスンの回）。実施済みは動かせない",
    await page.locator('[data-item][data-movable]').count() === 6 && await page.locator('[data-item="5"][data-movable]').count() === 0);

  // 一般貸出（山田 太郎・練習室A 11:00〜12:30・連絡先あり・未払い）を、ホールの 16:00〜17:30 へ
  const c1 = await center('[data-item="1"]');
  await drag(c1, { x: c1.x + 300 * PXM, y: await rowY(5) });
  const ct = (await page.getByTestId("move-confirm").textContent()) ?? "";
  check("確認：「山田 太郎様の予約を、11/27（金）11:00〜12:30 2階 練習室A から、16:00〜17:30 ホール に変更しますか？」", ct.includes("山田 太郎様の予約を、11/27（金）11:00〜12:30 2階 練習室A から、16:00〜17:30 ホール に変更しますか？"), ct);
  check("一般貸出は、料金の前後（税込）が出る：¥1,650 → ¥2,475（ホールの料金。DB の quote_price の結果）", ((await page.getByTestId("move-price").textContent()) ?? "").includes("料金（税込） ¥1,650 → ¥2,475") && !((await page.getByTestId("move-price").textContent()) ?? "").includes("変わりません"), (await page.getByTestId("move-price").textContent()) ?? "");
  check("連絡先が入っているときは、「お客さんには連絡が行きません。連絡先：090-1234-5678」と出る", ((await page.getByTestId("move-contact").textContent()) ?? "").includes("お客さんには連絡が行きません。連絡先：090-1234-5678"));
  check("入金済みでなければ、「入金済みです」は出ない", await page.getByTestId("move-paid").count() === 0);
  await dlg.getByRole("button", { name: "やめる" }).click();
  await page.waitForTimeout(300);
  check("「やめる」で、何も書き換えない", calls.length === 0 && await dlg.count() === 0);

  await drag(c1, { x: c1.x + 300 * PXM, y: await rowY(5) });
  await dlg.getByRole("button", { name: "変更する" }).click();
  await page.waitForTimeout(500);
  const p1 = calls[0];
  check("「変更する」で、予約の部屋・開始・終了だけを書き換える（予約の編集の保存と同じ update。定期レッスン用の関数は使わない）",
    !!p1 && !p1.rpc && /id=eq\.1\b/.test(p1.url) && p1.body.room_id === 5 && p1.body.start_at === t("16:00") && p1.body.end_at === t("17:30") && Object.keys(p1.body).sort().join(",") === "end_at,extras,room_id,start_at", JSON.stringify(p1));
  const un = page.getByTestId("move-undo");
  check("変更したあと、「元に戻す」が出る", ((await un.textContent()) ?? "").includes("山田 太郎様の予約を変更しました") && ((await un.textContent()) ?? "").includes("元に戻す"));
  await un.getByRole("button", { name: "元に戻す" }).click();
  await page.waitForTimeout(500);
  const p2 = calls[1];
  check("「元に戻す」は、書き換えた予約の元の部屋・時間（練習室A・11:00〜12:30）に書き戻す", !!p2 && !p2.rpc && /id=eq\.1\b/.test(p2.url) && p2.body.room_id === 1 && p2.body.start_at === t("11:00") && p2.body.end_at === t("12:30"), JSON.stringify(p2));

  // 入金済み・連絡先なし（佐藤 花子・練習室A 17:15〜18:45）
  const c2 = await center('[data-item="2"]');
  await drag(c2, { x: c2.x + 15 * PXM, y: await rowY(2) });
  const ct2 = (await page.getByTestId("move-confirm").textContent()) ?? "";
  check("連絡先がないときは、「連絡先がないため、お客さんに連絡できません。」と出る。入金済みなら「入金済みです。」も出る", ((await page.getByTestId("move-contact").textContent()) ?? "").includes("連絡先がないため、お客さんに連絡できません。")
    && ((await page.getByTestId("move-paid").textContent()) ?? "").includes("入金済みです。") && ct2.includes("佐藤 花子様の予約を、11/27（金）17:15〜18:45 2階 練習室A から、17:30〜19:00 2階 練習室B に変更しますか？"), ct2);
  check("同じ料金（部屋の種類が同じ）なら「（変わりません）」と出る", ((await page.getByTestId("move-price").textContent()) ?? "").includes("（変わりません）"));
  await dlg.getByRole("button", { name: "やめる" }).click();
  await page.waitForTimeout(300);

  // メンテナンス（ピアノ調律）：お客さんがいないので、連絡の案内は出さない。料金も出さない
  const c3 = await center('[data-item="3"]');
  await drag(c3, { x: c3.x + 60 * PXM, y: await rowY(2) });
  check("メンテナンスは動かせて、お客さん向けの連絡・料金の案内は出ない", ((await page.getByTestId("move-confirm").textContent()) ?? "").includes("ピアノ調律様の予約を、") && await page.getByTestId("move-contact").count() === 0 && await page.getByTestId("move-price").count() === 0);
  await dlg.getByRole("button", { name: "やめる" }).click();
  await page.waitForTimeout(300);

  // 重なり：サーバーが弾く（置く前は赤、置いたあとは理由が出る）
  await page.route(/\/rest\/v1\/reservations/, (r) => r.request().method() === "PATCH" ? r.fulfill({ status: 409, json: { code: "23P01", message: "conflicting key value violates exclusion constraint" } }) : r.fallback());
  const n0 = calls.length;
  await drag(c1, { x: c1.x + 375 * PXM, y: c1.y }, { hold: true });   // 同じ部屋の 17:15（佐藤 花子と重なる）
  check("重なる場所は、置く前から赤い影になる", (await ghost.getAttribute("data-bad")) === "true");
  await page.mouse.up();
  await page.waitForTimeout(500);
  check("置いても確認は出る（サーバーが最終の判定をする）", await page.getByTestId("move-confirm").count() === 1);
  await dlg.getByRole("button", { name: "変更する" }).click();
  await page.waitForTimeout(500);
  check("サーバーが重なりで弾いたときは、「元に戻す」は出ない（予約は動かない）", calls.length === n0 + 1 && await page.getByTestId("move-undo").count() === 0);
  const ad = page.getByRole("alertdialog");
  check("ドラッグ移動を断られたとき：画面の真ん中にポップアップ（alertdialog）が出る。見出しは「移動できませんでした」、理由つき、押すまで消えない", await ad.count() === 1 && ((await ad.getByRole("heading").textContent()) ?? "") === "移動できませんでした" && ((await ad.textContent()) ?? "").includes("定期レッスンがすでに2件") && ((await ad.textContent()) ?? "").includes("×"), (await ad.textContent().catch(() => "")) ?? "");
  await page.waitForTimeout(1500);
  check("ドラッグ移動を断られたとき：時間がたっても消えない。後ろの操作は止まる（背景が全面を覆う）", await ad.count() === 1 && await page.getByTestId("fail-backdrop").evaluate((e) => { const r = e.getBoundingClientRect(); return r.width >= innerWidth - 1 && r.height >= innerHeight - 1; }));
  await ad.getByRole("button", { name: "閉じる" }).click();
  await page.waitForTimeout(300);
  check("ドラッグ移動を断られたとき：「閉じる」で消える", await ad.count() === 0);

  await ctx.close();
}
{
  // 手動修正が入っている一般貸出：料金は手動修正のまま
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url, { reservations: RESERVATIONS.map((x) => (x.id === 1 ? { ...x, price_override: 1000, price_net: 1000, price_total: 1100 } : x)) });
  const b = await page.locator('[data-item="1"]').boundingBox();
  const from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  const rb = await page.locator('[data-track="5"]').boundingBox();
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x + 12, from.y, { steps: 2 });
  await page.mouse.move(from.x + 300 * (20 / 15), rb.y + rb.height / 2, { steps: 10 }); await page.mouse.up();
  await page.waitForTimeout(500);
  check("手動修正が入っているときは、「料金は手動修正のままです（税込 ¥1,100）。」と出る（料金の前後は出さない）", ((await page.getByTestId("move-price").textContent()) ?? "").includes("料金は手動修正のままです（税込 ¥1,100）。") && !((await page.getByTestId("move-price").textContent()) ?? "").includes("→"));
  await ctx.close();
}


// ───────── 連絡先の名前・公式LINEの案内・1人あたりの料金 ─────────
{
  console.log("--- 部品：LINE のリンク・1人あたりの料金");
  check("LINE の URL は、1か所の定数（https://line.me/R/ti/p/@193zuazn）", LINE_ADD_URL === "https://line.me/R/ti/p/@193zuazn" && lineHref(LINE_ADD_URL) === LINE_ADD_URL);
  check("URL が空・空白・https でないときは、案内を出さない（null）", lineHref("") === null && lineHref("   ") === null && lineHref(null) === null && lineHref(undefined) === null && lineHref("http://line.me/x") === null && lineHref("line.me/x") === null);
  check("1人あたりは、税込の合計を人数で割って切り上げる：1,210÷2＝605（割り切れる）・1,430÷4＝357.5→358（端数あり）",
    JSON.stringify(perPerson(1210, 2)) === '{"amount":605,"exact":true}' && JSON.stringify(perPerson(1430, 4)) === '{"amount":358,"exact":false}' && perPerson(1000, 3)?.amount === 334);
  check("1人（以下）や、人数が数でないときは出さない", perPerson(1210, 1) === null && perPerson(1210, 0) === null && perPerson(1210, NaN) === null);
}
{
  const { ctx, page } = await open({ ...devices["iPhone 13"], defaultBrowserType: undefined });
  console.log("--- 一般の画面（スマホ）：連絡先の名前・1人あたり・公式LINE");
  const dlg = page.getByRole("dialog");
  check("ページの一番下に、小さく「公式LINE 友だち追加」のリンクがある（新しいタブで開く・rel=noopener noreferrer）",
    (await page.getByTestId("line-footer").textContent())?.trim() === "公式LINE 友だち追加" && (await page.getByTestId("line-footer").getAttribute("href")) === "https://line.me/R/ti/p/@193zuazn"
    && (await page.getByTestId("line-footer").getAttribute("target")) === "_blank" && (await page.getByTestId("line-footer").getAttribute("rel")) === "noopener noreferrer");
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  check("連絡先の欄の名前は「連絡先（電話番号 または LINEの名前）」で、任意。説明文は今のまま", ((await dlg.locator('label:has(input[autocomplete="tel"]) > span').first().textContent()) ?? "").includes("連絡先（電話番号 または LINEの名前）")
    && ((await dlg.locator("#contact-hint").textContent()) ?? "").trim() === "お店からのご連絡用（電話番号、または、公式LINEの友だちならLINEの名前）。お店の人だけが見られます。");
  check("1人のときは、「1人あたり」は出ない（総額だけ）", await dlg.getByTestId("per-person").count() === 0 && ((await dlg.getByTestId("public-price").textContent()) ?? "").includes("¥1,100"));
  await dlg.getByLabel("人数").selectOption("2");
  await page.waitForTimeout(500);
  check("2人（1時間・総額 ¥1,210）：「1人あたり ¥605（税込）」。割り切れるので「約」は付かない。総額は今までどおり", ((await dlg.getByTestId("per-person").textContent()) ?? "").trim() === "1人あたり ¥605（税込）" && ((await dlg.getByTestId("public-price").textContent()) ?? "").includes("¥1,210"), (await dlg.getByTestId("per-person").textContent().catch(() => "")) ?? "");
  await dlg.getByLabel("人数").selectOption("4");
  await page.waitForTimeout(500);
  check("4人（総額 ¥1,430）：割り切れないので「1人あたり約 ¥358（税込・端数は切り上げ）」", ((await dlg.getByTestId("per-person").textContent()) ?? "").trim() === "1人あたり約 ¥358（税込・端数は切り上げ）", (await dlg.getByTestId("per-person").textContent()) ?? "");
  await dlg.getByPlaceholder("十字 太郎").fill("テスト 花子");
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  await page.waitForTimeout(500);
  const dt = (await dlg.textContent()) ?? "";
  check("完了画面にも「1人あたり」が出る（約 ¥358）", dt.includes("1人あたり") && dt.includes("約 ¥358（税込・端数は切り上げ）") && dt.includes("料金¥1,430（税込）"), dt.slice(0, 160));
  check("完了画面に「公式LINEの友だちになっておくと、キャンセルなどのご連絡がLINEで届きます」と「友だち追加」ボタンが出る（新しいタブ・rel=noopener noreferrer）",
    ((await dlg.getByTestId("line-invite").textContent()) ?? "").includes("公式LINEの友だちになっておくと、キャンセルなどのご連絡がLINEで届きます")
    && (await dlg.getByTestId("line-add").textContent())?.trim() === "友だち追加" && (await dlg.getByTestId("line-add").getAttribute("href")) === "https://line.me/R/ti/p/@193zuazn"
    && (await dlg.getByTestId("line-add").getAttribute("target")) === "_blank" && (await dlg.getByTestId("line-add").getAttribute("rel")) === "noopener noreferrer");
  check("完了画面でも、画面が横にはみ出さない（LINE の案内を足しても）", !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await ctx.close();
}
{
  // ホール（人数で料金が変わらない）：1人あたりは出さない
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  await page.route(/\/rest\/v1\/rooms/, (r) => r.fulfill({ json: ROOMS.map((x) => ({ ...x, is_hall: true })) }));
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("人数").selectOption("3");
  await page.waitForTimeout(500);
  check("ホールなど、人数で料金が変わらない部屋では、2人以上でも「1人あたり」は出ない（総額は出る）", await dlg.getByTestId("per-person").count() === 0 && await dlg.getByTestId("public-price").count() === 1);
  await dlg.getByPlaceholder("十字 太郎").fill("ホール 利用");
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  await page.waitForTimeout(500);
  check("ホールの完了画面にも「1人あたり」は出ない", !((await dlg.textContent()) ?? "").includes("1人あたり"));
  await ctx.close();
}


// ───────── お客さんによる取り消し：完了画面のリンク・この端末に覚える・あなたの予約・/cancel・メール欄 ─────────
const STORE_KEY = "jujido.myBookings.v1";
const MYB = (o = {}) => ({ code: CODE, start_at: "2026-11-28T14:00:00+09:00", end_at: "2026-11-28T15:00:00+09:00", room: "2階 練習室A", people: 2, deadline: "2026-11-28T12:00:00+09:00", ...o });
{
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] }, "/", NOW, LESSON_INFO, (pg) =>
    pg.addInitScript(() => { navigator.share = async (d) => { window.__shared = d; }; }));
  console.log("--- 一般の画面：予約完了の取り消しリンク");
  const dlg = page.getByRole("dialog");
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  await dlg.getByPlaceholder("十字 太郎").fill("取り消し 太郎");
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  await page.waitForTimeout(600);
  const link = `${new URL(url).origin}/cancel#${CODE}`;
  check("完了画面に「予約の確認・取り消しページ」のリンクが出る（コピーできる形）", ((await dlg.getByTestId("cancel-link-box").textContent()) ?? "").includes("予約の確認・取り消しページ") && !((await dlg.getByTestId("cancel-link-box").textContent()) ?? "").includes("この予約を取り消すリンク") && (await dlg.getByTestId("cancel-link").inputValue()) === link, await dlg.getByTestId("cancel-link").inputValue());
  check("取り消せる期限（11月27日(金) 12:00 まで）と、「このリンクを知っている人は、予約を取り消せます。人に見せないでください。スクリーンショットなどで残しておくと、あとで見られます。」が書いてある",
    ((await dlg.getByTestId("cancel-deadline").textContent()) ?? "").includes("取り消せる期限：11月27日(金) 12:00 まで") && ((await dlg.getByTestId("cancel-link-box").textContent()) ?? "").includes("このリンクを知っている人は、予約を取り消せます。人に見せないでください。スクリーンショットなどで残しておくと、あとで見られます。"));
  await dlg.getByTestId("cancel-copy").click();
  await page.waitForTimeout(300);
  check("「このページのリンクをコピー」で、リンクがクリップボードに入り、「コピーしました」と出る（ボタンの名前も確かめる）", ((await dlg.getByTestId("cancel-copy").textContent()) ?? "").trim() === "このページのリンクをコピー" && (await page.evaluate(() => navigator.clipboard.readText())) === link && await dlg.getByTestId("cancel-copied").count() === 1);
  check("（上の続き）", (await page.evaluate(() => navigator.clipboard.readText())) === link && await dlg.getByTestId("cancel-copied").count() === 1);
  await dlg.getByTestId("cancel-share").click();
  await page.waitForTimeout(200);
  check("共有できる端末では「共有」ボタンが出て、押すとリンクを共有に渡す", (await page.evaluate(() => window.__shared?.url)) === link);
  const st = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "null"), STORE_KEY);
  check("「この端末に覚える」にチェックがあるので、取り消しコードと予約の要約（日付・時間・部屋・人数）がこの端末に保存される", Array.isArray(st) && st.length === 1 && st[0].code === CODE && st[0].room === "2階 練習室A" && st[0].people === 1 && st[0].start_at === t("14:00") && st[0].end_at === t("15:00") && !!st[0].deadline, JSON.stringify(st));
  await closeSheet(page);
  check("予約画面の目立つ場所に「あなたの予約」が出る（11月27日(金) 14:00〜15:00 2階 練習室A）", ((await page.getByTestId("my-bookings").textContent()) ?? "").includes("11月27日(金) 14:00〜15:00 2階 練習室A") && ((await page.getByTestId("my-bookings").textContent()) ?? "").includes("取り消す"));
  // 「覚える」をはずすと、保存された予約のコードも消える
  const p2 = await pubPoint(page, 1, "16:00");
  await page.mouse.click(p2.x, p2.y);
  await page.waitForTimeout(400);
  await dlg.getByTestId("remember").uncheck();
  check("「この端末に覚える」をはずすと、保存された取り消しコードも消え、「あなたの予約」も消える", (await page.evaluate((k) => localStorage.getItem(k), STORE_KEY)) === null && await page.getByTestId("my-bookings").count() === 0);
  await dlg.getByPlaceholder("十字 太郎").fill("共用 パソコン");
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  await page.waitForTimeout(600);
  check("チェックをはずしたままの予約は、取り消しコードを保存しない（共用の端末で、ほかの人に取り消されないように）。完了画面のリンクは出る", (await page.evaluate((k) => localStorage.getItem(k), STORE_KEY)) === null && await dlg.getByTestId("cancel-link").count() === 1);
  await ctx.close();
}
{
  // 共有できない端末（パソコンなど）では、共有ボタンは出ない。取り消し不可の設定では、リンクを出さない
  CANCEL_ON = false;
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } }, "/", NOW, LESSON_INFO, (pg) => pg.addInitScript(() => { Object.defineProperty(navigator, "share", { value: undefined, configurable: true }); }));
  const dlg = page.getByRole("dialog");
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  await dlg.getByPlaceholder("十字 太郎").fill("取り消し 不可");
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  await page.waitForTimeout(600);
  check("取り消し不可の設定のときは、確認・取り消しページのリンクを出さず、何も保存しない。「この予約は、取り消しができません。ご都合が悪くなったときは、お店にご連絡ください。」と公式LINEの案内が出る", await dlg.getByTestId("cancel-link-box").count() === 0 && ((await dlg.getByTestId("no-cancel-notice").textContent()) ?? "").includes("この予約は、取り消しができません。ご都合が悪くなったときは、お店にご連絡ください。") && (await dlg.getByTestId("no-cancel-line").getAttribute("href")) === "https://line.me/R/ti/p/@193zuazn" && (await page.evaluate((k) => localStorage.getItem(k), STORE_KEY)) === null && await dlg.getByTestId("line-invite").count() === 1);
  CANCEL_ON = true;
  await ctx.close();
}
{
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } }, "/", NOW, LESSON_INFO, (pg) => pg.addInitScript(() => { Object.defineProperty(navigator, "share", { value: undefined, configurable: true }); }));
  const dlg = page.getByRole("dialog");
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  await dlg.getByPlaceholder("十字 太郎").fill("共有 なし");
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  await page.waitForTimeout(600);
  check("共有に対応していない端末では、「共有」ボタンは出ない（コピーだけ）", await dlg.getByTestId("cancel-share").count() === 0 && await dlg.getByTestId("cancel-copy").count() === 1);
  await ctx.close();
}
{
  // 「あなたの予約」から取り消す
  const store = JSON.stringify([MYB(), MYB({ code: "f".repeat(64), start_at: "2026-11-26T14:00:00+09:00", end_at: "2026-11-26T15:00:00+09:00" })]);
  let result = true, token = null, slotsReq = 0;
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } }, "/", NOW, LESSON_INFO, (pg) => {
    pg.addInitScript(([k, v]) => { if (!localStorage.getItem(k) && !sessionStorage.getItem("seeded")) { localStorage.setItem(k, v); sessionStorage.setItem("seeded", "1"); } }, [STORE_KEY, store]);
    pg.route(/\/rest\/v1\/rpc\/public_cancel_by_token/, (r) => { token = r.request().postDataJSON().p_token; return typeof result === "string" ? r.fulfill({ status: 400, json: { code: "P0001", message: result } }) : r.fulfill({ json: result }); });
    pg.on("request", (r) => { if (/booked_slots/.test(r.url())) slotsReq++; });
  });
  console.log("--- 一般の画面：あなたの予約から取り消す");
  const my = page.getByTestId("my-bookings");
  check("「あなたの予約」には、これからの予約だけが出る（過去の分は自動で消える）", await page.locator("[data-mybooking]").count() === 1 && ((await my.textContent()) ?? "").includes("11月28日(土) 14:00〜15:00 2階 練習室A　2人")
    && (await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).length, STORE_KEY)) === 1);
  await my.getByRole("button", { name: "取り消す" }).click();
  await page.waitForTimeout(400);
  const cf = page.getByTestId("my-confirm");
  check("「取り消す」を押すと、確認画面が出る（まだ取り消さない）", ((await cf.textContent()) ?? "").includes("11月28日(土) 14:00〜15:00 2階 練習室A") && ((await cf.textContent()) ?? "").includes("取り消しますか？") && token === null);
  // 取り消せない（期限切れなど）：同じ「見つかりません、または取り消せません」
  result = false;
  await page.getByTestId("my-go").click();
  await page.waitForTimeout(500);
  check("取り消せなかったときは、理由を区別せず「見つかりません、または取り消せません。この予約は、お店にご連絡ください。」と、公式LINEの友だち追加リンクが出る",
    ((await page.getByTestId("cancel-notfound").textContent()) ?? "").includes("この予約は、見つかりません、または取り消せません。") && ((await page.getByTestId("cancel-notfound").textContent()) ?? "").includes("この予約は、お店にご連絡ください。")
    && (await page.getByTestId("cancel-line").getAttribute("href")) === "https://line.me/R/ti/p/@193zuazn" && (await page.getByTestId("cancel-line").getAttribute("rel")) === "noopener noreferrer" && (await page.getByTestId("cancel-line").getAttribute("target")) === "_blank");
  await closeSheet(page);
  // 接続元の回数の上限
  result = "短時間に何度も確認されました。しばらく時間をおいてから、もう一度お試しください";
  await my.getByRole("button", { name: "取り消す" }).click();
  await page.waitForTimeout(300);
  await page.getByTestId("my-go").click();
  await page.waitForTimeout(500);
  check("上限に達したときは、その案内（しばらく時間をおく）が出る", ((await page.getByRole("dialog").textContent()) ?? "").includes("しばらく時間をおいてから"));
  await closeSheet(page);
  // 取り消せた
  result = true;
  const before = slotsReq;
  await my.getByRole("button", { name: "取り消す" }).click();
  await page.waitForTimeout(300);
  await page.getByTestId("my-go").click();
  await page.waitForTimeout(700);
  check("確認で「取り消す」を押すと、public_cancel_by_token にコードを送り、「あなたの予約」から消え、取り消したことが出る（空き状況も読み直す）",
    token === CODE && await page.getByTestId("my-bookings").count() === 0 && ((await page.getByTestId("my-done").textContent()) ?? "").includes("の予約を取り消しました。") && slotsReq > before
    && (await page.evaluate((k) => localStorage.getItem(k), STORE_KEY)) === null);
  await ctx.close();
}
{
  // /cancel ページ
  const A = { room_name: "2階 練習室A", start_at: "2026-11-28T14:00:00+09:00", end_at: "2026-11-28T15:00:00+09:00", people: 2, deadline: "2026-11-28T12:00:00+09:00" };
  let lookup = [A], cancelResult = true, token = null, lookups = 0;
  const origin = new URL(url).origin, leaked = [];
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } }, "/", NOW, LESSON_INFO, (pg) => {
    pg.addInitScript(([k, v]) => { localStorage.setItem(k, v); }, [STORE_KEY, JSON.stringify([MYB()])]);
    pg.route(/\/rest\/v1\/rpc\/public_reservation_by_token/, (r) => { lookups++; return typeof lookup === "string" ? r.fulfill({ status: 400, json: { code: "P0001", message: lookup } }) : r.fulfill({ json: lookup }); });
    pg.route(/\/rest\/v1\/rpc\/public_cancel_by_token/, (r) => { token = r.request().postDataJSON().p_token; return r.fulfill({ json: cancelResult }); });
    pg.on("request", (r) => { const u = new URL(r.url()); if (u.origin === origin && (r.url().includes(CODE) || (r.postData() ?? "").includes(CODE))) leaked.push(r.url()); });
  });
  console.log("--- /cancel ページ");
  await page.goto(`${url}/cancel#${CODE}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  const sm = (await page.getByTestId("cancel-summary").textContent()) ?? "";
  check("/cancel#コード で、予約の内容（日付・時間・部屋・人数）と、取り消せる期限が出る", sm.includes("11月28日(土)") && sm.includes("14:00〜15:00") && sm.includes("2階 練習室A") && sm.includes("2人") && ((await page.locator("main").textContent()) ?? "").includes("取り消せる期限：11月28日(土) 12:00 まで"));
  check("検索に出さない（noindex）。リンク先にこのページのアドレスを伝えない（referrer は no-referrer）", /noindex/.test((await page.locator('meta[name="robots"]').getAttribute("content")) ?? "") && (await page.locator('meta[name="referrer"]').getAttribute("content")) === "no-referrer");
  check("コードは「#」より後ろ。お店のサーバー（このサイト）には、コードを含む通信は一切ない", leaked.length === 0, leaked.join(","));
  await page.getByTestId("cancel-start").click();
  check("「この予約を取り消す」を押すと、確認が出る（まだ取り消さない）", await page.getByTestId("cancel-confirm").count() === 1 && token === null);
  await page.getByText("やめる", { exact: true }).click();
  check("「やめる」で、確認が閉じる（取り消さない）", await page.getByTestId("cancel-confirm").count() === 0 && token === null);
  await page.getByTestId("cancel-start").click();
  await page.getByTestId("cancel-go").click();
  await page.waitForTimeout(500);
  check("確認で「取り消す」を押すと、コードを送って取り消し、「予約を取り消しました。」と出る。この端末の「あなたの予約」からも消える",
    token === CODE && ((await page.getByTestId("cancel-done").textContent()) ?? "").includes("予約を取り消しました。") && (await page.evaluate((k) => localStorage.getItem(k), STORE_KEY)) === null);
  // 見つからない・取り消せない：同じ案内
  lookup = []; lookups = 0;
  await page.goto(`${url}/cancel#${CODE}`, { waitUntil: "networkidle" });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  check("コードが合わない・期限切れ・対象外のときは、同じ「見つかりません、または取り消せません。この予約は、お店にご連絡ください。」と公式LINEの友だち追加リンク", ((await page.getByTestId("cancel-notfound").textContent()) ?? "").includes("見つかりません、または取り消せません。")
    && (await page.getByTestId("cancel-line").getAttribute("href")) === "https://line.me/R/ti/p/@193zuazn" && await page.getByTestId("cancel-start").count() === 0);
  lookup = [A]; lookups = 0;
  await page.goto(`${url}/cancel#abc`, { waitUntil: "networkidle" });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  check("形が違うコード（短すぎるなど）は、サーバーに問い合わせず、同じ案内を出す", lookups === 0 && await page.getByTestId("cancel-notfound").count() === 1);
  await page.goto(`${url}/cancel`, { waitUntil: "networkidle" });
  await page.reload({ waitUntil: "networkidle" });
  check("コードがないときも、同じ案内（何も問い合わせない）", lookups === 0 && await page.getByTestId("cancel-notfound").count() === 1);
  lookup = "短時間に何度も確認されました。しばらく時間をおいてから、もう一度お試しください";
  await page.goto(`${url}/cancel#${CODE}`, { waitUntil: "networkidle" });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  check("接続元の回数の上限に達したときは、その案内が出る", ((await page.getByTestId("cancel-limit").textContent()) ?? "").includes("しばらく時間をおいてから"));
  lookup = [A]; cancelResult = false;
  await page.goto(`${url}/cancel#${CODE}`, { waitUntil: "networkidle" });
  await page.reload({ waitUntil: "networkidle" });
  await page.getByTestId("cancel-start").click();
  await page.getByTestId("cancel-go").click();
  await page.waitForTimeout(500);
  check("確認のあとで取り消せなかった（期限切れなど）ときも、同じ案内", await page.getByTestId("cancel-notfound").count() === 1 && await page.getByTestId("cancel-done").count() === 0);
  await ctx.close();
}
{
  // お客さん向けメール：メールアドレスの欄は、スイッチ（customer_mail_enabled）がオンのときだけ
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  const dlg = page.getByRole("dialog");
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  check("お客さん向けメールがオフ（customer_mail_enabled=false）のときは、メールアドレスの欄そのものを出さない。案内も出さない", await dlg.getByLabel("メールアドレス").count() === 0 && !((await dlg.textContent()) ?? "").includes("いまはメールをお送りできません") && !((await dlg.textContent()) ?? "").includes("取り消しリンクをメールでお送りします"));
  await ctx.close();
  CUSTOMER_MAIL = true;
  const o = await open({ viewport: { width: 1366, height: 900 } });
  const d2 = o.page.getByRole("dialog");
  const bodies = [];
  o.page.on("request", (r) => { if (/rpc\/create_reservation/.test(r.url())) bodies.push(r.postDataJSON()); });
  const p3 = await pubPoint(o.page, 1, "14:00");
  await o.page.mouse.click(p3.x, p3.y);
  await o.page.waitForTimeout(400);
  const em = d2.getByLabel("メールアドレス");
  check("オンのときは、「メールアドレス（任意）」の欄が出る。説明は「予約の確認と、取り消しのリンクをお送りします（任意）」。連絡先より上にある。autocomplete=email", await em.count() === 1 && ((await d2.textContent()) ?? "").includes("予約の確認と、取り消しのリンクをお送りします（任意）") && (await em.boundingBox()).y < (await d2.getByLabel(/連絡先/).boundingBox()).y && (await em.getAttribute("autocomplete")) === "email" && (await em.getAttribute("maxlength")) === "100");
  await d2.getByPlaceholder("十字 太郎").fill("メール 花子");
  await em.fill("hanako@example.test");
  await d2.getByRole("button", { name: /で予約する/ }).click();
  await o.page.waitForTimeout(600);
  check("入れたメールアドレスが、予約と一緒に送られる（p_email）。完了画面に「確認メールをお送りします」", bodies[0]?.p_email === "hanako@example.test" && await d2.getByTestId("mailed").count() === 1, JSON.stringify(bodies[0]));
  check("メールアドレスも「この端末に覚える」の対象（次に開いたとき最初から入る）", (await o.page.evaluate(() => JSON.parse(localStorage.getItem("jujido.booking.v1") ?? "{}").email)) === "hanako@example.test");
  await closeSheet(o.page);
  const p4 = await pubPoint(o.page, 1, "17:00");
  await o.page.mouse.click(p4.x, p4.y);
  await o.page.waitForTimeout(400);
  check("次に開くと、メールアドレスが最初から入っている", await d2.getByLabel("メールアドレス").inputValue() === "hanako@example.test");
  await d2.getByLabel("メールアドレス").fill("");
  await d2.getByPlaceholder("十字 太郎").fill("メール なし");
  await d2.getByRole("button", { name: /で予約する/ }).click();
  await o.page.waitForTimeout(600);
  check("メールアドレスを空にすると、p_email は null（送らない）。「確認メールをお送りします」も出ない", bodies[1]?.p_email === null && await d2.getByTestId("mailed").count() === 0);
  CUSTOMER_MAIL = false;
  await o.ctx.close();
}
{
  // 管理画面：お客さんが取り消した予約・取り消し期限・お客さん向けメールの設定
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面：お客さんによる取り消し");
  await page.getByRole("button", { name: "開く" }).first().click();
  await page.waitForTimeout(400);
  const dt = (await page.getByRole("dialog").textContent()) ?? "";
  check("お客さんが取り消した予約を開くと、「お客さんが取り消し」とメールアドレスが分かる", dt.includes("お客さんが取り消し") && dt.includes("メール tanaka@example.test"), dt.slice(-120));
  await closeSheet(page);
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("button", { name: "通知・予約の制限", exact: true }).click();
  await page.waitForTimeout(500);
  const form = page.getByRole("form", { name: "通知と制限の設定" });
  check("お客さん向けの確認メールはオフ（初期値）。取り消せる期限は 120 分（2時間前まで）", !(await form.getByLabel("お客さん向けの確認メールをオンにする").isChecked()) && await form.getByLabel("取り消せる期限").inputValue() === "120");
  await form.getByLabel("お客さん向けの確認メールをオンにする").check();
  await form.getByRole("button", { name: "保存" }).click();
  check("Edge Function の URL がないままお客さん向けメールはオンにできない", ((await form.textContent()) ?? "").includes("お客さん向けの確認メールをオンにするには、Edge Function の URL を入れてください。"));
  await form.getByLabel("Edge Function の URL").fill("https://abc.supabase.co/functions/v1/notify-reservation");
  await form.getByLabel("取り消せる期限").fill("-1");
  const np = page.waitForRequest((r) => /rest\/v1\/notify_settings/.test(r.url()) && r.method() === "PATCH");
  const sp = page.waitForRequest((r) => /rest\/v1\/shop_settings/.test(r.url()) && r.method() === "PATCH");
  await form.getByRole("button", { name: "保存" }).click();
  const nb = (await np).postDataJSON(), sb2 = (await sp).postDataJSON();
  check("保存すると、お客さん向けメールのスイッチ・1時間の上限と、取り消せる期限（-1＝取り消し不可）が保存される", nb.customer_mail_enabled === true && nb.customer_mail_per_hour === 20 && sb2.cancel_deadline_min === -1 && sb2.cancel_try_hour === 10, JSON.stringify([nb, sb2]).slice(0, 200));
  await ctx.close();
}


// ───────── 取り消せない時間の予約の案内（期限を過ぎている・取り消し不可）と、文言 ─────────
{
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  console.log("--- 一般の画面：取り消せない時間の予約の案内");
  const dlg = page.getByRole("dialog");
  const open1 = async (time) => { const p = await pubPoint(page, 1, time); await page.mouse.click(p.x, p.y); await page.waitForTimeout(400); };
  // いまは 9:00。期限は開始の2時間前：開始が 11:00 より前なら、すでに期限を過ぎている（10:00 の予約は、取り消せない）
  await open1("10:00");
  const nc = dlg.getByTestId("no-cancel-notice");
  check("選んだ開始時刻（10:00）が、取り消せる期限（開始の2時間前＝8:00）をすでに過ぎているときは、送信ボタンの上に「この予約は、取り消しができません。ご都合が悪くなったときは、お店にご連絡ください。」と公式LINEのリンクが出る",
    ((await nc.textContent()) ?? "").includes("この予約は、取り消しができません。ご都合が悪くなったときは、お店にご連絡ください。") && (await dlg.getByTestId("no-cancel-line").getAttribute("href")) === "https://line.me/R/ti/p/@193zuazn"
    && (await dlg.getByTestId("no-cancel-line").getAttribute("rel")) === "noopener noreferrer" && await nc.evaluate((n) => !!(n.compareDocumentPosition(document.querySelector('[data-testid="booking-bar"] button[type=submit]')) & Node.DOCUMENT_POSITION_FOLLOWING)));
  await dlg.getByPlaceholder("十字 太郎").fill("期限 すぎ");
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  await page.waitForTimeout(600);
  check("予約完了の画面でも、期限を過ぎているときは、リンク・期限は出さず、同じ案内を出す。何も保存しない",
    await dlg.getByTestId("cancel-link-box").count() === 0 && await dlg.getByTestId("cancel-deadline").count() === 0 && ((await dlg.getByTestId("no-cancel-notice").textContent()) ?? "").includes("この予約は、取り消しができません。")
    && (await page.evaluate((k) => localStorage.getItem(k), STORE_KEY)) === null);
  await closeSheet(page);
  await open1("14:00");
  check("開始が期限より先（14:00・期限は12:00）なら、案内は出ない", await dlg.getByTestId("no-cancel-notice").count() === 0);
  // 開始を動かすと、案内が切り替わる（− / ＋ は15分ずつ）
  await ctx.close();
}
{
  CANCEL_MIN = -1;
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  const dlg = page.getByRole("dialog");
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  check("取り消し不可の設定（-1）のときは、いつの予約でも、フォームに「この予約は、取り消しができません。」の案内が出る", await dlg.getByTestId("no-cancel-notice").count() === 1);
  await dlg.getByPlaceholder("十字 太郎").fill("取り消し 不可");
  await dlg.getByRole("button", { name: /で予約する/ }).click();
  await page.waitForTimeout(600);
  check("取り消し不可の設定のとき、完了画面でも、リンクは出さず同じ案内を出す", await dlg.getByTestId("cancel-link-box").count() === 0 && await dlg.getByTestId("no-cancel-notice").count() === 1);
  CANCEL_MIN = 120;
  await ctx.close();
}
{
  // 設定が読めないとき（migration 026 の前など）は、案内を出さない（取り消せるものとして扱う）
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } });
  await page.route(/\/rest\/v1\/rpc\/public_config/, (r) => r.fulfill({ status: 404, json: { code: "PGRST202", message: "not found" } }));
  await page.reload({ waitUntil: "networkidle" });
  const p = await pubPoint(page, 1, "10:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  check("取り消せる期限が読めないときは、「取り消しができません」の案内は出さない（勝手に断らない）", await page.getByRole("dialog").getByTestId("no-cancel-notice").count() === 0);
  await ctx.close();
}
{
  // メール欄がオフのときの連絡先の文言／「あなたの予約」の確認・取り消しページ
  const store = JSON.stringify([MYB()]);
  const { ctx, page } = await open({ viewport: { width: 1366, height: 900 } }, "/", NOW, LESSON_INFO, (pg) =>
    pg.addInitScript(([k, v]) => { localStorage.setItem(k, v); }, [STORE_KEY, store]));
  const lk = page.getByTestId("my-page-link");
  check("「あなたの予約」の各行に「予約の確認・取り消しページ」へのリンクがある（新しいタブ・noopener noreferrer）", (await lk.textContent())?.trim() === "予約の確認・取り消しページ" && (await lk.getAttribute("href")) === `/cancel#${CODE}` && (await lk.getAttribute("target")) === "_blank" && (await lk.getAttribute("rel")) === "noopener noreferrer");
  await page.goto(`${url}/cancel#${CODE}`, { waitUntil: "networkidle" });
  check("/cancel のタイトルと見出しが「予約の確認・取り消しページ」", (await page.title()).includes("予約の確認・取り消しページ") && ((await page.locator("h1").textContent()) ?? "").includes("予約の確認・取り消しページ"));
  await ctx.close();
}


// ───────── 定期レッスンの2件重なり：予約表の2段表示・ドラッグ・駐車場の警告 ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  const two = R(3, "16:30", "17:30", "重ね 生徒", { category: "lesson", payment: "free", status: "tentative", lesson_id: 1, parking: 0 });
  const third = R(5, "16:00", "17:00", "三つ目 生徒", { category: "lesson", payment: "free", status: "tentative", lesson_id: 1, parking: 6 });
  const moves = [];
  page.on("request", (r) => { if (/rpc\/(move|unmove)_lesson_session/.test(r.url())) moves.push(r.postDataJSON()); });
  await openAdmin(page, url, { reservations: [...RESERVATIONS, two, third] });
  console.log("--- 管理画面：定期レッスンの2件重なり（2段表示・ドラッグ）");
  const PXM = 20 / 15;
  const rowY = async (room) => { const b = await page.locator(`[data-track="${room}"]`).boundingBox(); return b.y + b.height / 2; };
  const a = page.locator('[data-item="4"]'), b = page.locator(`[data-item="${two.id}"]`);
  check("重なっている2件が、上の段（0）と下の段（1）に分かれる", (await a.getAttribute("data-lane")) !== null && (await b.getAttribute("data-lane")) !== null && (await a.getAttribute("data-lane")) !== (await b.getAttribute("data-lane")));
  const lay = await page.evaluate(() => [...document.querySelectorAll("[data-lane]")].map((e) => { const r = e.getBoundingClientRect(), t = e.querySelector("span").getBoundingClientRect(); return { lane: e.dataset.lane, top: t.top - r.top, bottom: t.bottom - r.top, bg: getComputedStyle(e).backgroundColor }; }));
  check("上の段の文字は上半分（0〜24px）、下の段の文字は下半分（24px〜）に収まり、文字が切れない。どちらも塗りつぶし", lay.length >= 2 && lay.filter((x) => x.lane === "0").every((x) => x.bottom <= 24) && lay.filter((x) => x.lane === "1").every((x) => x.top >= 25 && x.bottom <= 48) && lay.every((x) => x.bg !== "rgba(0, 0, 0, 0)"), JSON.stringify(lay));
  await page.screenshot({ path: "screenshots/stack-ui.png" });
  check("重なっていない予約は、ふだんの高さ（段の印がない）", (await page.locator('[data-item="6"]').getAttribute("data-lane")) === null);
  const clipA = await a.evaluate((el) => el.style.clipPath), clipB = await b.evaluate((el) => el.style.clipPath);
  check("重なっている時間だけ半分の高さになる（clip-path）", clipA.startsWith("polygon(") && clipB.startsWith("polygon("));
  // 下の段をクリック → その予約が開く
  const bb = await b.boundingBox();
  await page.mouse.click(bb.x + 8 * PXM * 2 + 20, bb.y + bb.height * 0.85);
  await page.waitForTimeout(400);
  const dlg = page.getByRole("dialog");
  check("下の段をクリックすると、その予約（重ね 生徒）が開く", await dlg.count() === 1 && (((await dlg.textContent()) ?? "").includes("重ね 生徒") || (await dlg.locator("input").evaluateAll((els) => els.map((e) => e.value))).includes("重ね 生徒") || (await dlg.getByRole("heading").allTextContents()).join().includes("重ね 生徒")), (await dlg.textContent().catch(() => "")) ?? "");
  await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  if (await dlg.count()) await closeSheet(page);
  // 三つ目を、2件ある時間（L-1 16:30〜）へ：赤
  const ghost = page.getByTestId("move-ghost");
  const c3 = async () => { const x = await page.locator(`[data-item="${third.id}"]`).boundingBox(); return { x: x.x + x.width / 2, y: x.y + x.height / 2 }; };
  let c = await c3();
  await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x + 12, c.y, { steps: 2 });
  await page.mouse.move(c.x + 30 * PXM, await rowY(3), { steps: 10 });
  check("2件ある時間（L-1 16:30）に、3件目の定期レッスンを置こうとすると、影が赤い", (await ghost.getAttribute("data-bad")) === "true", (await ghost.textContent()) ?? "");
  await page.mouse.move(c.x - 60 * PXM, await rowY(3), { steps: 10 });
  check("1件しかない時間（L-1 15:00〜16:00）なら、赤くない（余白は見ない・重なりは2件まで）", (await ghost.getAttribute("data-bad")) === null, (await ghost.textContent()) ?? "");
  await page.mouse.up(); await page.waitForTimeout(400);
  const ct = (await page.getByTestId("move-confirm").textContent().catch(() => "")) ?? "";
  check("離すと確認が出る。駐車場が上限を超えるので、警告「駐車場が9台を超えています（最大11台）」が出る（止めない）", ct.includes("駐車場が9台を超えています（最大11台）") && await dlg.getByRole("button", { name: "変更する" }).isEnabled(), ct);
  await dlg.getByRole("button", { name: "変更する" }).click(); await page.waitForTimeout(500);
  check("「変更する」で move_lesson_session が呼ばれる（2段の下側からも動かせる）", moves.length === 1 && moves[0].p_reservation === third.id, JSON.stringify(moves));
  // 定期レッスン以外は、定期レッスンと重ねられない：一般貸出（練習室A 17:15〜）を L-1 の 16:00 へ → 赤
  const r1 = page.locator('[data-item="2"]'); const rb = await r1.boundingBox();
  await page.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2); await page.mouse.down(); await page.mouse.move(rb.x + rb.width / 2 + 12, rb.y + rb.height / 2, { steps: 2 });
  await page.mouse.move(rb.x + rb.width / 2 - 60 * PXM, await rowY(3), { steps: 10 });
  check("定期レッスン以外（一般貸出）を、定期レッスンの時間に置こうとすると赤い（今までどおり）", (await ghost.getAttribute("data-bad")) === "true");
  await page.keyboard.press("Escape"); await page.mouse.up(); await page.waitForTimeout(300);
  await ctx.close();
}


// ───────── 一般の画面：お知らせバナー ─────────
{
  const N = (id, body, o = {}) => ({ id, body, link_url: null, sort_order: id, active: true, created_at: t("08:00"), ...o });
  const banner = (page) => page.getByTestId("notice-banner");
  console.log("--- 一般の画面：お知らせバナー");
  NOTICES = [];
  let { ctx, page } = await open({ viewport: { width: 380, height: 800 } });
  check("0本のときは、何も出さない", await banner(page).count() === 0);
  await ctx.close();
  NOTICES = null;
  ({ ctx, page } = await open({ viewport: { width: 380, height: 800 } }));
  check("読み込みに失敗したときは、バナーを出さず、予約表はそのまま使える", await banner(page).count() === 0 && await page.locator("[data-track]").count() === 2);
  await ctx.close();
  NOTICES = [N(1, "年末年始は休業します")];
  ({ ctx, page } = await open({ viewport: { width: 380, height: 800 } }));
  check("1本だけなら、切り替えず固定（点・送りボタンは出ない）。バナーは一番上", ((await banner(page).textContent()) ?? "").includes("年末年始は休業します") && await page.getByTestId("notice-dots").count() === 0
    && (await banner(page).boundingBox()).y < 2);
  await page.clock.fastForward(12000);
  await page.waitForTimeout(200);
  check("1本のときは、時間がたっても変わらない", ((await banner(page).textContent()) ?? "").includes("年末年始は休業します"));
  await ctx.close();
  NOTICES = [N(1, "一つ目のお知らせ"), N(2, "二つ目のお知らせ", { link_url: "https://line.me/R/ti/p/@193zuazn" }), N(3, "三つ目 <b>太字</b>のつもり")];
  ({ ctx, page } = await open({ viewport: { width: 380, height: 800 } }));
  const txt = async () => (((await page.getByTestId("notice-text").textContent()) ?? "").trim());
  check("複数あるとき、最初は1本目。右に点が本数ぶん出る", await txt() === "一つ目のお知らせ" && await page.getByTestId("notice-dots").getByRole("button", { name: /お知らせ \d／3/ }).count() === 3);
  await page.clock.fastForward(5200);
  await page.waitForTimeout(300);
  check("5秒たつと、次のお知らせに切り替わる（リンクつきは、https のリンクになる）", await txt() === "二つ目のお知らせ" && (await page.getByTestId("notice-text").locator("a").getAttribute("href")) === "https://line.me/R/ti/p/@193zuazn"
    && (await page.getByTestId("notice-text").locator("a").getAttribute("rel")) === "noopener noreferrer" && (await page.getByTestId("notice-text").locator("a").getAttribute("target")) === "_blank");
  await page.getByRole("button", { name: "次のお知らせ" }).click();
  await page.waitForTimeout(200);
  check("「›」で手動で次へ送れる。HTML は文字のまま表示し、タグとして働かない", await txt() === "三つ目 <b>太字</b>のつもり" && await page.getByTestId("notice-text").locator("b").count() === 0);
  await page.getByTestId("notice-dots").getByRole("button", { name: "お知らせ 1／3" }).click();
  await page.waitForTimeout(200);
  check("点を押すと、そのお知らせへ移る", await txt() === "一つ目のお知らせ");
  check("切り替わりは、ふわっと現れる（動きを減らす設定でなければ、animation がある）", (await page.getByTestId("notice-text").evaluate((el) => getComputedStyle(el).animationName)) === "notice-fade");
  await ctx.close();
  // 動きを減らす設定：ふわっとした動きをやめる
  NOTICES = [N(1, "一つ目"), N(2, "二つ目")];
  ({ ctx, page } = await open({ viewport: { width: 380, height: 800 }, reducedMotion: "reduce" }));
  check("動きを減らす設定の人には、切り替えの動き（animation）をやめる", (await page.getByTestId("notice-text").evaluate((el) => getComputedStyle(el).animationName)) === "none");
  await ctx.close();
  // javascript: などのリンクは、リンクにしない
  NOTICES = [N(1, "怪しいリンク", { link_url: "javascript:alert(1)" })];
  ({ ctx, page } = await open({ viewport: { width: 380, height: 800 } }));
  check("https:// で始まらないリンク先は、リンクにしない（文字だけ）", await page.getByTestId("notice-text").locator("a").count() === 0 && (await txt()) === "怪しいリンク");
  await ctx.close();
  NOTICES = [];
}

// ───────── 一般の画面：○△×（選び方・今の時刻・△）と、スマホ幅の見た目 ─────────
{
  console.log("--- 一般の画面：○△×の選び方・過ぎた時間");
  const { ctx, page } = await open({ viewport: { width: 380, height: 800 } }, "/", `${DAY}T12:40:00+09:00`);
  const bands = (room) => page.locator(`[data-track="${room}"] [data-band]`).evaluateAll((els) => els.map((e) => `${e.dataset.band}:${e.dataset.bandStart}-${e.dataset.bandEnd}`).join(" "));
  const first = ((await bands(1)).split(" ")[0]);
  check("過ぎた時間（12:40より前）は、予約済みと同じ×の帯になる（受付開始は今から）", first.startsWith("x:600-") && Number(first.split("-")[1]) >= M("12:40"), first);
  check("スマホ幅でも、1時間の幅は80pxのまま（15分の線はなし）。×の記号がある", (await page.locator('[data-track="1"]').evaluate((el) => getComputedStyle(el).backgroundSize)) === "80px 100%" && await page.locator("[data-mark=x]").count() > 0);
  const p = await pubPoint(page, 1, "14:00");
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  const s = await sheetTimes(page).catch(() => null);
  check("○の上をタップすると予約フォームが開く（開始 14:00・1時間）", s?.start === "14:00" && s?.end === "15:00", s ? `${s.start}〜${s.end}` : "開かない");
  await closeSheet(page);
  const px = await pubPoint(page, 1, "11:30");
  await page.mouse.click(px.x, px.y);
  await page.waitForTimeout(400);
  check("×の上は選べない（フォームが開かない）", await page.locator('[role="dialog"]').count() === 0);
  await ctx.close();
  // PC：なぞって選ぶ
  const pc = await open({ viewport: { width: 1366, height: 900 } });
  const a = await pubPoint(pc.page, 3 > 2 ? 1 : 1, "13:00");
  await pc.page.mouse.move(a.x, a.y); await pc.page.mouse.down();
  for (let i = 1; i <= 8; i++) { await pc.page.mouse.move(a.x + (M("14:30") - M("13:00")) * TPX * i / 8, a.y); await pc.page.waitForTimeout(16); }
  await pc.page.mouse.up();
  await pc.page.waitForTimeout(400);
  const s2 = await sheetTimes(pc.page).catch(() => null);
  check("PC：なぞって選べる（13:00→14:30）", s2?.start === "13:00" && s2?.end === "14:45", s2 ? `${s2.start}〜${s2.end}` : "開かない");
  await pc.ctx.close();
}


// ───────── 管理画面：お知らせの設定（追加・並べ替え・非表示・削除） ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面：お知らせ");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("navigation", { name: "設定の項目" }).getByRole("button", { name: "お知らせ", exact: true }).click();
  await page.waitForTimeout(500);
  const rows = () => page.getByRole("list", { name: "お知らせ一覧" }).locator("li[data-notice]");
  const bodies = async () => rows().evaluateAll((els) => els.map((e) => e.querySelector("input").value));
  check("登録済みのお知らせが並び順どおりに出る", (await bodies()).join("|") === "年末年始は休業します|公式LINEができました");
  await page.getByLabel(/お知らせの文（40字まで）/).fill("a".repeat(41));
  await page.getByRole("button", { name: "追加", exact: true }).click();
  check("41字は、画面で止める（文は40字まで）", ((await page.getByRole("alert").first().textContent()) ?? "").includes("40字まで") && page.notices.length === 2);
  await page.getByLabel(/お知らせの文（40字まで）/).fill("新しいお知らせ");
  await page.getByLabel(/リンク先（任意/).fill("http://example.com");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  check("リンク先が https:// で始まらないものは、画面で止める", ((await page.getByRole("alert").first().textContent()) ?? "").includes("https://") && page.notices.length === 2);
  await page.getByLabel(/リンク先（任意/).fill("https://example.com/news");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await page.waitForTimeout(400);
  const added = page.notices.at(-1);
  check("追加できる（文・リンク先・表示する・並び順は最後）", page.notices.length === 3 && added.body === "新しいお知らせ" && added.link_url === "https://example.com/news" && added.active === true && added.sort_order === 3 && (await bodies()).at(-1) === "新しいお知らせ", JSON.stringify(added));
  // 並べ替え：3本目を1つ上へ
  await rows().nth(2).getByRole("button", { name: "上へ" }).click();
  await page.waitForTimeout(500);
  check("「上へ」で並び順が入れ替わる（新しい → 2番目）。並び順の番号が1・2・3に振り直される", (await bodies()).join("|") === "年末年始は休業します|新しいお知らせ|公式LINEができました"
    && [...page.notices].sort((x, y) => x.sort_order - y.sort_order).map((x) => x.id).join(",") === "1,3,2", JSON.stringify(page.notices.map((x) => [x.id, x.sort_order])));
  check("先頭の「上へ」と、末尾の「下へ」は押せない", await rows().first().getByRole("button", { name: "上へ" }).isDisabled() && await rows().last().getByRole("button", { name: "下へ" }).isDisabled());
  // 非表示
  await rows().nth(1).getByLabel("表示する").uncheck();
  await page.waitForTimeout(400);
  check("「表示する」を外すと、非表示（active=false）になる（一覧には残る）", page.notices.find((x) => x.id === 3).active === false && await rows().count() === 3);
  // 削除
  page.once("dialog", (d) => d.accept());
  await rows().nth(1).getByRole("button", { name: "削除" }).click();
  await page.waitForTimeout(400);
  check("削除できる", page.notices.length === 2 && (await bodies()).join("|") === "年末年始は休業します|公式LINEができました");
  // 保存：文を変える
  await rows().first().getByLabel("お知らせの文").fill("年末年始は 12/29〜1/3 休業");
  await rows().first().getByRole("button", { name: "保存" }).click();
  await page.waitForTimeout(400);
  check("文を直して保存できる", page.notices[0].body === "年末年始は 12/29〜1/3 休業");
  // サーバーが断ったとき（権限など）は、ポップアップ
  await page.route(/\/rest\/v1\/notices/, (r) => r.request().method() === "POST" ? r.fulfill({ status: 403, json: { code: "42501", message: "denied" } }) : r.fallback());
  await page.getByLabel(/お知らせの文（40字まで）/).fill("断られる");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await page.waitForTimeout(400);
  check("DB が断ったときは、ポップアップ「追加できませんでした」が出る", ((await page.getByRole("alertdialog").getByRole("heading").textContent().catch(() => "")) ?? "") === "追加できませんでした");
  await ctx.close();
}


// ───────── ○△×の記号の置き場所・15分/1時間の線・半角カナ ─────────
{
  console.log("--- 一般の画面：記号の置き場所・線・半角カナ");
  const short = bandsCalc([{ start: 600, end: 615 }, { start: 645, end: 660 }], [], 600, 720);
  check("30分未満の帯（15分・30分未満）は、帯としては出る（記号は画面側で省く）", short.some((b) => b.kind === "free" && b.end - b.start === 30));
  check("半角カナを全角に直す（ﾄﾞﾗﾑｾｯﾄ → ドラムセット）。数字・英字・全角はそのまま", zen("ﾄﾞﾗﾑｾｯﾄ") === "ドラムセット" && zen("2階 練習室A") === "2階 練習室A" && zen("ｸﾞﾗﾝﾄﾞﾋﾟｱﾉ ｱｯﾌﾟﾗｲﾄ") === "グランドピアノ アップライト" && zen("ホール") === "ホール");
  const rooms = [{ id: 1, name: "ﾎｰﾙ", color: "#444", capacity: 30, description: null, sort_order: 1, instruments: "ｸﾞﾗﾝﾄﾞﾋﾟｱﾉ" }];
  const { ctx, page } = await open({ viewport: { width: 380, height: 800 } }, "/", NOW, LESSON_INFO, (pg) => pg.route(/\/rest\/v1\/rooms/, (r) => r.fulfill({ json: rooms })));
  const nm = (await page.locator('[data-room="1"]').textContent()) ?? "";
  check("部屋名・常設楽器の半角カナは、表示で全角になる（ﾎｰﾙ → ホール、ｸﾞﾗﾝﾄﾞﾋﾟｱﾉ → グランドピアノ）", nm.includes("ホール") && nm.includes("グランドピアノ") && !/[\uFF61-\uFF9F]/.test(nm), nm);
  // 記号は、帯の長さによらず、いつも帯の中央（長い帯も中央に固定。横スクロールで動かない）。30分未満は記号なし
  const geo = () => page.evaluate(() => [...document.querySelectorAll('[data-track="1"] [data-band]')].map((b) => {
    const r = b.getBoundingClientRect(), m = b.querySelector("[data-mark]")?.getBoundingClientRect();
    return { k: b.dataset.band, w: r.width, l: r.left, r: r.right, pos: b.querySelector("[data-mark]")?.dataset.markPos ?? null, mc: m ? (m.left + m.right) / 2 : null, ml: m?.left ?? null, mr: m?.right ?? null };
  }));
  let g = await geo();
  check("どの帯も、記号は帯の中央（2時間以内も、2時間を超える長い帯も）", g.filter((x) => x.pos).length > 0 && g.filter((x) => x.pos).every((x) => x.pos === "center" && Math.abs(x.mc - (x.l + x.r) / 2) < 2), JSON.stringify(g).slice(0, 200));
  check("長い帯（2時間超）がある", g.some((x) => x.w > 162));
  const rel0 = g.filter((x) => x.pos).map((x) => Math.round(x.mc - x.l));
  for (const sx of [150, 300, 100000]) {
    await page.locator("[data-timeline]").evaluate((el, v) => { el.scrollLeft = v; }, sx);
    await page.waitForTimeout(200);
    g = await geo();
    check(`横に ${sx === 100000 ? "右端まで" : sx + "px"} スクロールしても、記号は帯の中央のまま動かず、帯の外にはみ出さない`, g.filter((x) => x.pos).map((x) => Math.round(x.mc - x.l)).join() === rel0.join() && g.filter((x) => x.pos).every((x) => x.ml >= x.l - 0.5 && x.mr <= x.r + 0.5));
  }
  check("見えている範囲に追従するための scroll 監視は、もうない（記号の位置は、スクロールで再計算されない）", !(await page.evaluate(() => !!document.querySelector('[data-mark-pos="visible-center"]'))));
  // 15分のマスは、なぞったときの強調で見せる
  const tr = await pubPoint(page, 1, "14:00");
  await page.mouse.click(tr.x, tr.y);
  await page.waitForTimeout(400);
  check("15分のマスの線は、選んだ範囲の強調の中にだけ出る（15分＝20px）", (await page.getByTestId("tl-preview").evaluate((el) => getComputedStyle(el).backgroundSize).catch(() => "")) === "20px 100%");
  await closeSheet(page);
  await ctx.close();
}


// ───────── 一般の画面：お知らせの固定表示・時間軸の始まり ─────────
{
  console.log("--- 一般の画面：お知らせの固定・時間軸の始まり");
  NOTICES = [{ id: 1, body: "固定のお知らせ", link_url: null, sort_order: 1, active: true, created_at: t("08:00") }];
  // 平日は 10:00 開店、ほかの曜日は 9:30 開店（週でいちばん早い開店は 9:30 → 表の左端は 9:00 に切り下がる）
  const hrs = [0, 1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w, open_time: w === 5 ? "10:00:00" : "09:30:00", close_time: "21:00:00", is_closed: false }));
  const { ctx, page } = await open({ viewport: { width: 380, height: 700 } }, "/", NOW, LESSON_INFO, (pg) => pg.route(/\/rest\/v1\/business_hours/, (r) => r.fulfill({ json: hrs })));
  const bn = page.getByTestId("notice-banner");
  const css = await bn.evaluate((el) => { const c = getComputedStyle(el); return { pos: c.position, top: c.top, z: Number(c.zIndex), h: el.getBoundingClientRect().height }; });
  check("お知らせバナーは、position: sticky; top: 0。薄いまま（高さ60px未満）", css.pos === "sticky" && css.top === "0px" && css.h < 60, JSON.stringify(css));
  check("重なり順：ダイアログ（z-50）より下、時間軸（z-20）より上", css.z > 20 && css.z < 50, String(css.z));
  await page.evaluate(() => window.scrollTo(0, 400));
  await page.waitForTimeout(200);
  check("スクロールしても、画面の上端に出たまま", Math.abs((await bn.boundingBox()).y) < 1);
  await page.evaluate(() => window.scrollTo(0, 0));
  const first = await page.locator('[data-track="1"] [data-band]').first().getAttribute("data-band-start");
  check("その日（金曜）の営業開始 10:00 から時間軸が始まる（週の最早の開店で切り下げた 9:00〜 の×は出ない）", Number(first) === 600, String(first));
  await ctx.close();
  // 別の日（土曜 28日）は 9:30 開店 → 9:30 から始まる。最初の時刻の目盛りは 10:00
  const sat = await open({ viewport: { width: 380, height: 700 } }, "/", `2026-11-28T08:00:00+09:00`, LESSON_INFO, (pg) => pg.route(/\/rest\/v1\/business_hours/, (r) => r.fulfill({ json: hrs })));
  const f2 = await sat.page.locator('[data-track="1"] [data-band]').first().getAttribute("data-band-start");
  check("土曜は 9:30 開店 → 9:30 から時間軸が始まる（9:00〜9:30 の×はない）。最初の目盛りは 10:00", Number(f2) === 570, String(f2));
  await sat.ctx.close();
  NOTICES = [];
}


// ───────── 一般の画面：15分の縦線（PC だけ）・15分のマスの強調（マウス） ─────────
{
  console.log("--- 一般の画面：15分の縦線（PC だけ）・15分のマスの強調");
  const pc = await open({ viewport: { width: 1366, height: 900 } });
  const q = pc.page.getByTestId("tl-quarter").first();
  const st = await q.evaluate((el) => { const c = getComputedStyle(el); return { d: c.display, pe: c.pointerEvents, bi: c.backgroundImage, bs: c.backgroundSize, z: c.zIndex }; });
  check("PC：15分ごとの縦線が、帯の上に重なって出る（15分＝20px・1時間＝80px）。pointer-events: none", st.d === "block" && st.pe === "none" && st.bs === "20px 100%, 80px 100%", JSON.stringify(st));
  check("線は、白と黒の薄い半透明（約12〜20%）。15分ごとより、1時間ごとのほうが少し濃い", /rgba\(0, 0, 0, 0\.13\)/.test(st.bi) && /rgba\(255, 255, 255, 0\.15\)/.test(st.bi) && /rgba\(0, 0, 0, 0\.2\)/.test(st.bi) && /rgba\(255, 255, 255, 0\.2\)/.test(st.bi), st.bi.slice(0, 160));
  check("線は帯の上（帯より前面）にあり、クリック・なぞりを妨げない", await pc.page.evaluate(() => { const o = document.querySelector('[data-testid="tl-quarter"]'), b = o.parentElement.querySelector("[data-band]"); return !!(b.compareDocumentPosition(o) & Node.DOCUMENT_POSITION_FOLLOWING); }));
  // 空きの帯にマウスを乗せると、15分のマスが強調される（×の帯の上では出ない）
  const hv = pc.page.getByTestId("tl-hover");
  const pf = await pubPoint(pc.page, 1, "14:00");
  await pc.page.mouse.move(pf.x + 20, pf.y);
  await pc.page.waitForTimeout(150);
  const hb = await hv.boundingBox().catch(() => null);
  check("PC：空きの帯にマウスを乗せると、15分のマス（幅20px）が強調される", !!hb && Math.round(hb.width) === 20 && (await hv.evaluate((el) => getComputedStyle(el).pointerEvents)) === "none", JSON.stringify(hb));
  const px = await pubPoint(pc.page, 1, "11:30");
  await pc.page.mouse.move(px.x, px.y);
  await pc.page.waitForTimeout(150);
  check("×の帯の上では、強調は出ない", await hv.count() === 0);
  await pc.page.mouse.move(pf.x, pf.y);
  await pc.page.waitForTimeout(100);
  await pc.page.mouse.click(pf.x, pf.y);
  await pc.page.waitForTimeout(400);
  check("線・強調があっても、クリックで予約フォームが開く", await pc.page.getByRole("dialog").count() === 1);
  await pc.ctx.close();
  // スマホ（指）：1時間ごとの線だけ
  const sp = await open({ viewport: { width: 380, height: 800 }, isMobile: true, hasTouch: true });
  const ss = await sp.page.getByTestId("tl-quarter").first().evaluate((el) => getComputedStyle(el).display);
  check("スマホ（指）：15分ごとの線は出ない（1時間ごとの線だけ）", ss === "none" && (await sp.page.locator('[data-track="1"]').evaluate((el) => getComputedStyle(el).backgroundSize)) === "80px 100%", ss);
  await sp.ctx.close();
}


// ───────── 予約フォーム：部屋のカード・つまみつきの時間の帯・下に固定の料金バー ─────────
{
  console.log("--- 予約フォーム：部屋のカード・時間のつまみ・固定バー");
  const PH = [{ id: 1, room_id: 1, kind: "room", path: "a.jpg", thumb_path: "a_t.jpg", caption: null, sort_order: 1 }];
  const { ctx, page } = await open({ viewport: { width: 380, height: 760 } }, "/", NOW, LESSON_INFO, (pg) => mockPhotos(pg, PH));
  const dlg = page.getByRole("dialog");
  const openAt = async (room, time) => { const p = await pubPoint(page, room, time); await page.mouse.click(p.x, p.y); await page.waitForTimeout(500); };
  await openAt(1, "13:00");
  // 1. 部屋のカード
  const card = dlg.getByTestId("room-card");
  const ct = (await card.textContent()) ?? "";
  check("部屋のカード：日付・部屋名・定員・常設楽器が出る（フォームの一番上）", ct.includes("11月27日") && ct.includes("2階 練習室A") && ct.includes("定員 5人") && ct.includes("ドラムセット") && (await card.boundingBox()).y < (await dlg.getByTestId("slider-track").boundingBox()).y);
  check("部屋の写真が1枚出る（部屋紹介と同じ取得）", await card.getByTestId("room-card-photo").count() === 1 && await card.getByTestId("room-card-placeholder").count() === 0);
  await dlg.getByTestId("change-room").click();
  await page.waitForTimeout(450);
  check("「部屋を変える」を押すと、シートが閉じて予約表に戻る", await page.getByRole("dialog").count() === 0 && await page.locator("[data-track]").count() === 2);
  await openAt(2, "16:30");
  check("写真のない部屋は、プレースホルダ（「写真なし」）", await dlg.getByTestId("room-card-placeholder").count() === 1 && await dlg.getByTestId("room-card-photo").count() === 0);
  await closeSheet(page);

  // 2. つまみ（部屋A 13:00。空き 12:30〜17:15 は4時間より長い）
  await openAt(1, "13:00");
  const track = dlg.getByTestId("slider-track");
  const axis = async () => (await track.getAttribute("data-axis")).split("-").map(Number);
  const hS = dlg.locator('[data-slider-handle="start"]'), hE = dlg.locator('[data-slider-handle="end"]');
  const val = async (h) => Number(await h.getAttribute("aria-valuenow"));
  const selVal = async (label) => Number(await dlg.getByLabel(label).inputValue());
  check("つまみは2つ（開始・終了）。role=slider・aria-valuenow・aria-valuetext（例：開始 13:00／終了 14:00）", await hS.getAttribute("role") === "slider" && await hE.getAttribute("role") === "slider" && await val(hS) === M("13:00") && await val(hE) === M("14:00")
    && await hS.getAttribute("aria-valuetext") === "開始 13:00" && await hE.getAttribute("aria-valuetext") === "終了 14:00");
  const hb = await hE.boundingBox(), hb2 = await hS.boundingBox();
  check("つまみの触れる範囲は44px以上", hb.width >= 44 && hb.height >= 44 && hb2.width >= 44 && hb2.height >= 44, `${hb.width}x${hb.height}`);
  let [a, z] = await axis();
  check("空きが長い（4時間超）ときは、選んだ範囲の前後に絞って拡大する（帯は4時間分）", z - a === 240 && a <= M("13:00") && z >= M("14:00"), `${a}-${z}`);
  check("1時間ごとの時刻の目盛りが出る", ((await dlg.getByTestId("time-slider").textContent()) ?? "").includes("14:00"));
  const grab = async (h) => { const b = await h.locator("i").boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const dragTo = async (h, minute) => {
    await dlg.locator(".overflow-y-auto").evaluate((el) => { el.scrollTop = 0; });
    await page.waitForTimeout(100);
    [a, z] = await axis();
    const tb = await track.boundingBox(), ppm = tb.width / (z - a);
    const c = await grab(h);
    await page.mouse.move(c.x, c.y); await page.mouse.down();
    await page.mouse.move(c.x + (tb.x + (minute - a) * ppm - c.x) / 2, c.y, { steps: 4 });
    await page.mouse.move(tb.x + (minute - a) * ppm, c.y, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(150);
  };
  await dragTo(hE, M("14:30"));
  check("終了のつまみを動かす（15分に吸い付く）→ 終了 14:30。選択式の時刻・長さの表示・ボタンも同じ状態", await val(hE) === M("14:30") && await selVal("終了時刻") === M("14:30") && ((await dlg.getByTestId("slider-len").textContent()) ?? "") === "1時間30分"
    && ((await dlg.getByRole("button", { name: /で予約する/ }).textContent()) ?? "").includes("13:00〜14:30（1時間30分）で予約する"));
  check("予約表の後ろの強調（tl-preview）も連動する（13:00-14:30）", ((await page.getByTestId("tl-preview").textContent()) ?? "").includes("13:00-14:30"));
  await dragTo(hE, M("17:00"));
  check("動かせる範囲の外へは動かせない：終了は、開始から3時間（16:00）で止まる", await val(hE) === M("16:00") && await selVal("終了時刻") === M("16:00"), String(await val(hE)));
  await dragTo(hS, M("12:30"));
  check("開始のつまみも、3時間の長さの上限で止まる（終了 16:00 なら、開始は 13:00 まで）", await val(hS) === M("13:00"), String(await val(hS)));
  await dragTo(hE, M("13:00"));
  check("最短30分で止まる（終了は 13:30 より前へ行かない）", await val(hE) === M("13:30") && ((await dlg.getByTestId("slider-len").textContent()) ?? "") === "30分", String(await val(hE)));
  await dragTo(hS, M("12:00"));
  check("空きの外（12:30 より前）へは行かない：開始は 12:30 で止まる", await val(hS) === M("12:30") && await selVal("開始時刻") === M("12:30"), String(await val(hS)));
  // 3. 選択式・－／＋・プリセットとの連動
  await dlg.getByRole("button", { name: "2時間", exact: true }).click();
  check("プリセット「2時間」→ つまみも 2時間（終了 14:30）", await val(hS) === M("12:30") && await val(hE) === M("14:30"));
  await dlg.getByRole("button", { name: "終了を15分遅く" }).click();
  check("終了の「＋」→ つまみも 14:45", await val(hE) === M("14:45"));
  await dlg.getByLabel("開始時刻").selectOption(String(M("13:15")));
  check("開始の選択式を変える → つまみも動く（開始 13:15）", await val(hS) === M("13:15") && await selVal("終了時刻") >= M("13:45"));
  await dlg.getByLabel("開始時刻").selectOption(String(M("16:30")));
  [a, z] = await axis();
  check("選択式で遠くへ動かすと、帯は選んだ範囲を含むように取り直される（4時間分のまま）", z - a === 240 && a <= M("16:30") && z >= await val(hE), `${a}-${z}`);
  // キーボード
  await dlg.getByRole("button", { name: "30分", exact: true }).click();
  await hE.focus();
  await page.keyboard.press("ArrowRight");
  check("キーボード：終了のつまみで右キー → 15分進む（終了 17:00 → 17:15）", await val(hE) === M("17:15") && await hE.getAttribute("aria-valuetext") === "終了 17:15", String(await val(hE)));
  await page.keyboard.press("ArrowLeft"); await page.keyboard.press("ArrowLeft"); await page.keyboard.press("ArrowLeft");
  check("キーボード：左キーでも、最短30分で止まる（終了は 開始+30分 まで）", await val(hE) === (await val(hS)) + 30);
  await hS.focus();
  await page.keyboard.press("ArrowLeft");
  check("キーボード：開始のつまみで左キー → 15分早まる", await val(hS) === M("16:15") && await selVal("開始時刻") === M("16:15"));
  await closeSheet(page);

  // 短い空きは、空き全体を拡大（部屋A 10:00〜11:00 の1時間）
  await openAt(1, "10:00");
  check("空きが短い（1時間）ときは、その空き全体を拡大する（10:00〜11:00）", ((await track.getAttribute("data-axis")) ?? "") === `${M("10:00")}-${M("11:00")}`, (await track.getAttribute("data-axis")) ?? "");
  await closeSheet(page);

  // 4. 駐車場の案内は、時間の部分のすぐ下（△の時間は赤）
  await openAt(1, "19:00");
  const order = await dlg.evaluate((d) => {
    const q = (x) => d.querySelector(x);
    const sl = q('[data-testid="time-slider"]'), pm = q('[data-testid="parking-msg"]'), pe = q('select[aria-label="人数"]');
    const after = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    return { ok: !!pm && after(sl, pm) && after(pm, pe), red: pm?.className.includes("border-red-600"), text: pm?.textContent };
  });
  check("駐車場の案内（parking-msg）は、時間の部分のすぐ下、人数の欄より上にある。△の時間に触れているときは赤の強調", order.ok && order.red && order.text === BUSY_MSG, JSON.stringify(order));
  await closeSheet(page);

  // 5. 下に固定のバー：料金（税込）・1人あたり・予約ボタン
  await openAt(1, "13:00");
  const bar = dlg.getByTestId("booking-bar");
  const barY0 = (await bar.boundingBox()).y;
  await dlg.locator(".overflow-y-auto").evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(250);
  const bb = await bar.boundingBox();
  check("スクロールして一番下まで進んでも、料金と予約ボタンの下部バーは同じ位置に固定されて見える", Math.abs(bb.y - barY0) < 1 && bb.y + bb.height <= 761 && await dlg.getByTestId("public-price").isVisible() && await dlg.getByRole("button", { name: /で予約する/ }).isVisible());
  check("料金（税込）が下部バーに出る（1時間 ¥1,100）", ((await bar.getByTestId("public-price").textContent()) ?? "").includes("¥1,100"), (await bar.textContent()) ?? "");
  check("料金・予約ボタンは、1つずつだけ（入力欄の下との重複はない）", await dlg.getByTestId("public-price").count() === 1 && await dlg.locator('button[type="submit"]').count() === 1);
  await dlg.getByLabel("人数").selectOption("2");
  await page.waitForTimeout(500);
  check("人数を2人にすると、1人あたり（¥605）も下部バーに出る", ((await bar.getByTestId("per-person").textContent()) ?? "").includes("¥605"), (await bar.textContent()) ?? "");
  await dragTo(hE, M("14:30"));
  await page.waitForTimeout(500);
  check("つまみで 1時間30分 にすると、料金も下部バーで更新される（2人・1.5時間 ¥1,815）", ((await bar.getByTestId("public-price").textContent()) ?? "").includes("¥1,815") && ((await bar.getByRole("button").textContent()) ?? "").includes("13:00〜14:30（1時間30分）で予約する"), (await bar.textContent()) ?? "");
  // 送信はバーのボタンから（フォームの外にあるボタンで、予約できる）
  const reqP = page.waitForRequest((r) => /rpc\/create_reservation/.test(r.url()));
  await dlg.getByPlaceholder("十字 太郎").fill("固定バー テスト");
  await bar.getByRole("button", { name: /で予約する/ }).click();
  const body = (await reqP).postDataJSON();
  check("下部バーの予約ボタンで、予約できる（13:00〜14:30・2人）", body.p_start_at === t("13:00") && body.p_end_at === t("14:30") && body.p_people === 2 && body.p_name === "固定バー テスト");
  await page.waitForTimeout(500);
  check("完了画面は今までどおり（ご予約内容・閉じる）。下部バーは出ない", ((await dlg.textContent()) ?? "").includes("ご予約内容") && await dlg.getByTestId("booking-bar").count() === 0);
  await ctx.close();
}


// ───────── 定期レッスンの回：削除を3つから選ぶ・駐車場の台数をあとから変更（migration 029） ─────────
{
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  console.log("--- 管理画面：定期レッスンの回の削除（3つから選ぶ）・台数の変更");
  const edit = page.getByRole("dialog").first();
  const openLesson = async () => { await page.locator('[data-item="4"]').click(); await page.waitForTimeout(400); };
  await openLesson();
  const del = page.getByRole("dialog", { name: "定期レッスンの回を削除" });
  const par = page.getByRole("dialog", { name: "駐車場の台数を変更" });
  check("定期レッスンの回の編集に、「削除…（この回のみ／この回以降／すべて）」が出る（従来の「削除」ボタンは出ない）。一般貸出の予約は従来のまま", await edit.getByTestId("delete-lesson").count() === 1 && await edit.getByRole("button", { name: "削除", exact: true }).count() === 0);
  // 削除のダイアログ
  await edit.getByTestId("delete-lesson").click();
  await page.waitForTimeout(500);
  const radios = await del.getByRole("radio").evaluateAll((els) => els.map((e) => ({ v: e.value, c: e.checked })));
  const labels = await del.getByTestId("scope-picker").locator("label").allTextContents();
  check("3つから選べる：この回のみ／この回以降／すべて（最初は「この回のみ」）", radios.map((r) => r.v).join() === "one,from,all" && radios[0].c && labels[0].startsWith("この回のみ") && labels[1].startsWith("この回以降") && labels[2].startsWith("すべて"), JSON.stringify(radios));
  const sum = async () => (((await del.getByTestId("scope-summary").textContent().catch(() => "")) ?? "").trim());
  await page.waitForTimeout(300);
  check("11月は会場費の請求がある月：「この回のみ」は削除できる回がなく、残る件数（1件・11月）を出す。削除ボタンは押せない", (await sum()).includes("削除できる回がありません") && ((await del.textContent()) ?? "").includes("会場費の請求がある月（11月）の回 1件は、請求の元になっているので、削除されずに残ります") && await del.getByTestId("scope-confirm").isDisabled());
  await del.locator('input[value="from"]').check();
  await page.waitForTimeout(400);
  check("「この回以降」：消える件数と日付の範囲を出す（「この回以降 4件（12/4〜12/25）を削除します。」）。11月の1件は残る", (await sum()).startsWith("この回以降 4件（12/4〜12/25）を削除します。") && ((await del.textContent()) ?? "").includes("1件は、請求の元になっている"), await sum());
  check("確認に「その回の駐車場の押さえ（台数）も、一緒になくなります」と出る", (await sum()).includes("駐車場の押さえ（台数）も、一緒になくなります"));
  await del.getByTestId("scope-confirm").click();
  await page.waitForTimeout(500);
  const dc = page.scopeCalls.filter((c) => c.name === "delete_lesson_sessions");
  check("「削除する」で delete_lesson_sessions が、範囲 from・過去は含めず・実行（p_dry_run=false）で呼ばれる。そのあと編集画面も閉じる", dc.at(-1).p_scope === "from" && dc.at(-1).p_include_past === false && dc.at(-1).p_dry_run === false && dc.at(-1).p_reservation === 4 && dc.some((c) => c.p_dry_run === true) && await page.getByRole("dialog").count() === 0, JSON.stringify(dc.at(-1)));
  // 「すべて」：既定は今日以降。過去を消すのは、チェックを入れたときだけ
  page.scopeMock.bills = {};
  await openLesson();
  await edit.getByTestId("delete-lesson").click();
  await del.locator('input[value="all"]').check();
  await page.waitForTimeout(500);
  check("「すべて」：既定は今日以降の回だけ（5件）。過去の回があるので、「過去の回も削除する（過去 3件）」のチェックが出る（最初は外れている）", (await sum()).startsWith("すべて 5件（11/27〜12/25）を削除します。") && (await sum()).includes("今日以降の回だけ") && await del.getByTestId("scope-past").count() === 1 && !(await del.getByTestId("scope-past").locator("input").isChecked()) && ((await del.getByTestId("scope-past").textContent()) ?? "").includes("過去 3件"), await sum());
  await del.getByTestId("scope-past").locator("input").check();
  await page.waitForTimeout(500);
  check("チェックを入れると、過去も含めて 8件（11/6〜12/25）になる。サーバーには p_include_past=true で聞く", (await sum()).startsWith("すべて 8件（11/6〜12/25）を削除します。") && page.scopeCalls.at(-1).p_include_past === true, await sum());
  await del.locator('input[value="from"]').check();
  await page.waitForTimeout(400);
  check("「この回以降」に切り替えると、過去のチェックは消える（この回以降は、これからの回）", await del.getByTestId("scope-past").count() === 0 && page.scopeCalls.at(-1).p_include_past === false);
  // サーバーが断ったとき：ポップアップ
  await page.route(/\/rest\/v1\/rpc\/delete_lesson_sessions/, (r) => r.request().postDataJSON().p_dry_run === false ? r.fulfill({ status: 403, json: { code: "42501", message: "denied" } }) : r.fallback());
  await del.getByTestId("scope-confirm").click();
  await page.waitForTimeout(500);
  check("DB が断ったときは、ポップアップ「削除できませんでした」が出る", ((await page.getByRole("alertdialog").getByRole("heading").textContent().catch(() => "")) ?? "") === "削除できませんでした");
  await page.getByRole("alertdialog").getByRole("button", { name: "閉じる" }).click();
  await page.unroute(/\/rest\/v1\/rpc\/delete_lesson_sessions/);
  await del.getByRole("button", { name: "やめる" }).click();
  await page.waitForTimeout(400);
  // 台数の変更
  await edit.getByTestId("change-parking").click();
  await page.waitForTimeout(500);
  check("「台数を変更…」で、台数の入力と、同じ3つの範囲の選び方（この回のみ／この回以降／すべて）が出る", await par.getByRole("radio").count() === 3 && await par.getByLabel("駐車場の台数").inputValue() === "5");
  await par.getByLabel("駐車場の台数").fill("3");
  await page.waitForTimeout(400);
  const psum = async () => (((await par.getByTestId("scope-summary").textContent().catch(() => "")) ?? "").trim());
  check("「この回のみ」・3台：1件（11/27）の駐車場を3台にする。警告は出ない", (await psum()).startsWith("この回のみ 1件（11/27）の駐車場を 3台にします。") && await par.getByText(/台を超えています/).count() === 0, await psum());
  await par.locator('input[value="from"]').check();
  await par.getByLabel("駐車場の台数").fill("8");
  await page.waitForTimeout(500);
  check("「この回以降」・8台：5件（11/27〜12/25）。上限（9台）を超える回があれば、黄色の注意（止めない）が出て、変更ボタンは押せる", (await psum()).startsWith("この回以降 5件（11/27〜12/25）の駐車場を 8台にします。")
    && ((await par.textContent()) ?? "").includes("駐車場が9台を超えています（最大12台）。超える回は 5件あります。注意だけで、変更はできます。") && await par.getByTestId("scope-confirm").isEnabled() && await page.getByRole("alertdialog").count() === 0, await psum());
  await par.locator('input[value="all"]').check();
  await page.waitForTimeout(400);
  check("「すべて」：今日以降の回すべて。サーバーには範囲 all・8台で聞く", (await psum()).startsWith("すべて 5件") && page.scopeCalls.at(-1).p_scope === "all" && page.scopeCalls.at(-1).p_parking === 8 && page.scopeCalls.at(-1).p_dry_run === true);
  await par.getByTestId("scope-confirm").click();
  await page.waitForTimeout(500);
  const pc = page.scopeCalls.filter((c) => c.name === "set_lesson_parking").at(-1);
  check("「変更する」で set_lesson_parking が、範囲 all・8台・実行（p_dry_run=false）で呼ばれる。編集画面も閉じる", pc.p_scope === "all" && pc.p_parking === 8 && pc.p_dry_run === false && pc.p_reservation === 4 && await page.getByRole("dialog").count() === 0, JSON.stringify(pc));
  // 一般貸出など、定期レッスンの回でない予約は、今までの削除のまま
  await page.locator('[data-item="1"]').click();
  await page.waitForTimeout(400);
  check("一般貸出の予約には、今までどおり「削除」ボタン（1件だけ削除）があり、範囲を選ぶ削除・台数の変更は出ない", await page.getByRole("dialog").getByRole("button", { name: "削除", exact: true }).count() === 1 && await page.getByTestId("delete-lesson").count() === 0 && await page.getByTestId("change-parking").count() === 0);
  await ctx.close();
}

// ───────── 前後の余白は5分単位（設定・一般画面の帯） ─────────
{
  console.log("--- 前後の余白：5分単位");
  const shorts = bandsCalc([{ start: 17 * 60, end: 17 * 60 + 5 }, { start: 15 * 60 + 55, end: 16 * 60 }], [{ start: 18 * 60 + 25, end: 19 * 60 + 5 }], 10 * 60, 21 * 60);
  check("余白5分の帯は、15分のマスに外側へ広げる（17:00〜17:05 → 17:00〜17:15。15:55〜16:00 → 15:45〜16:00。選べるマスと帯が合う）。駐車場なし（18:25〜19:05）も 18:15〜19:15", shorts.some((b) => b.kind === "x" && b.start === 17 * 60 && b.end === 17 * 60 + 15) && shorts.some((b) => b.kind === "x" && b.start === 15 * 60 + 45 && b.end === 16 * 60) && shorts.some((b) => b.kind === "warn" && b.start === 18 * 60 + 15 && b.end === 19 * 60 + 15), JSON.stringify(shorts.map((b) => [b.kind, b.start, b.end])));
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("navigation", { name: "設定の項目" }).getByRole("button", { name: "定期レッスン", exact: true }).click();
  await page.waitForTimeout(500);
  await page.getByLabel("定期レッスンの前後の余白（分）").fill("7");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  check("前後の余白は5分単位だけ（7分は画面で止める）", ((await page.getByRole("alert").first().textContent()) ?? "").includes("5分単位"));
  let body = null;
  page.on("request", (r) => { if (/shop_settings/.test(r.url()) && r.method() === "PATCH") body = r.postDataJSON(); });
  await page.getByLabel("定期レッスンの前後の余白（分）").fill("5");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForTimeout(400);
  check("5分で保存できる。保存後の説明に「再計算は要りません」が出る", body?.lesson_buffer_min === 5 && ((await page.locator("main").textContent()) ?? "").includes("再計算は要りません"), JSON.stringify(body));
  check("余白の入力は5分刻み（step=5）", (await page.getByLabel("定期レッスンの前後の余白（分）").getAttribute("step")) === "5");
  await ctx.close();
}


// ───────── 請求のある月の回の削除・日付の年・定期レッスンの5分単位・無期限（migration 030） ─────────
{
  console.log("--- 回の削除：請求のある月・年つきの日付");
  check("日付の範囲：今年の中だけなら年なし（12/4〜12/25）、1日だけは12/22", rangeText("2026-12-04", "2026-12-25", 2026) === "12/4〜12/25" && rangeText("2026-12-22", "2026-12-22", 2026) === "12/22");
  check("日付の範囲：今年でない年（来年など）にかかるときは、両端に年を付ける（2027/1/5〜2027/12/14）。1日だけでも年つき", rangeText("2027-01-05", "2027-12-14", 2026) === "2027/1/5〜2027/12/14" && rangeText("2027-03-02", "2027-03-02", 2026) === "2027/3/2" && rangeText("2026-12-20", "2027-02-01", 2026) === "2026/12/20〜2027/2/1");
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  const edit = page.getByRole("dialog").first();
  const del = page.getByRole("dialog", { name: "定期レッスンの回を削除" });
  const par = page.getByRole("dialog", { name: "駐車場の台数を変更" });
  const openLesson = async () => { await page.locator('[data-item="4"]').click(); await page.waitForTimeout(400); await edit.getByTestId("delete-lesson").click(); await page.waitForTimeout(500); };
  const sum = async () => (((await del.getByTestId("scope-summary").textContent().catch(() => "")) ?? "").trim());
  // 未収の請求がある月の回は、削除できる。黄色の注意とリンクを出す
  page.scopeMock.bills = { "2026-11": "unpaid", "2026-12": "unpaid" };
  await openLesson();
  await page.waitForTimeout(300);
  check("未収の請求がある月（11月）の回も、「この回のみ」で削除できる（削除ボタンが押せる）", (await sum()).startsWith("この回のみ 1件（11/27）を削除します。") && await del.getByTestId("scope-confirm").isEnabled());
  const un = ((await del.getByTestId("scope-unpaid").textContent().catch(() => "")) ?? "");
  check("黄色の注意：「11月の会場費の請求は作成済みです。回数が変わる場合は、売上 → 会場費で金額を直してください。」＋会場費の画面へのリンク。請求は自動では変えない", un.includes("11月の会場費の請求は作成済みです。回数が変わる場合は、売上 → 会場費で金額を直してください。") && un.includes("請求は自動では変わりません") && await del.getByTestId("scope-venue-link").count() === 1 && await page.getByRole("alertdialog").count() === 0);
  await del.getByTestId("scope-venue-link").click();
  await page.waitForTimeout(500);
  check("リンクを押すと、削除の画面と編集画面を閉じて、売上 → 会場費（定期レッスン）の11月が開く", await page.getByRole("dialog").count() === 0 && (await page.getByRole("button", { name: "会場費（定期レッスン）", exact: true }).getAttribute("aria-pressed")) === "true");
  // 入金済みの月だけ残る・未収の月は消せる（両方出る）
  await page.getByRole("button", { name: "予約表", exact: true }).click();
  await page.waitForTimeout(500);
  page.scopeMock.bills = { "2026-11": "paid", "2026-12": "unpaid" };
  await openLesson();
  await del.locator('input[value="from"]').check();
  await page.waitForTimeout(500);
  const all1 = ((await del.textContent()) ?? "");
  check("この回以降：入金済みの11月の回1件は残る（入金済みと明記）。未収の12月の4件は消える対象で、12月の請求の注意が出る", (await sum()).startsWith("この回以降 4件（12/4〜12/25）を削除します。") && all1.includes("入金済みの会場費の請求がある月（11月）の回 1件は、請求の元になっているので、削除されずに残ります") && all1.includes("12月の会場費の請求は作成済みです"));
  check("11月（入金済み）の回だけの「この回のみ」は、削除できる回がない（残る）", await (async () => { await del.locator('input[value="one"]').check(); await page.waitForTimeout(400); return (await sum()).includes("削除できる回がありません") && await del.getByTestId("scope-confirm").isDisabled() && await del.getByTestId("scope-unpaid").count() === 0; })());
  // 年つきの日付（来年にかかるとき）
  page.scopeMock.yearShift = 1;
  await del.locator('input[value="from"]').check();
  await page.waitForTimeout(500);
  check("削除：来年にかかるときは、年つきで「この回以降 4件（2027/12/4〜2027/12/25）を削除します。」", (await sum()).startsWith("この回以降 4件（2027/12/4〜2027/12/25）を削除します。"), await sum());
  await del.getByRole("button", { name: "やめる" }).click();
  await page.waitForTimeout(300);
  await edit.getByTestId("change-parking").click();
  await page.waitForTimeout(500);
  await par.locator('input[value="from"]').check();
  await page.waitForTimeout(500);
  check("台数の変更も、年つき：「この回以降 5件（2027/11/27〜2027/12/25）の駐車場を 5台にします。」", (((await par.getByTestId("scope-summary").textContent()) ?? "").trim()).startsWith("この回以降 5件（2027/11/27〜2027/12/25）の駐車場を"), ((await par.getByTestId("scope-summary").textContent()) ?? ""));
  page.scopeMock.yearShift = 0;
  await par.locator('input[value="all"]').check(); await par.locator('input[value="from"]').check();
  await page.waitForTimeout(500);
  check("今年の中だけなら、年は付かない（11/27〜12/25）", (((await par.getByTestId("scope-summary").textContent()) ?? "").trim()).includes("（11/27〜12/25）"));
  await ctx.close();
}

{
  console.log("--- 定期レッスン：5分単位・期間（無期限／終了日）");
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  await page.getByRole("button", { name: "定期レッスン", exact: true }).click();
  await page.waitForTimeout(500);
  const dlg = page.getByRole("dialog");
  const items = page.getByRole("list", { name: "定期レッスン一覧" }).locator("li");
  const badges = await items.evaluateAll((els) => els.map((e) => ({ t: e.textContent, endless: e.textContent.includes("無期限") })));
  check("一覧：終了日がなく自動延長がある定期には「無期限」のバッジが出る（終了日がある定期には出ない）", badges.some((b) => b.endless) && badges.filter((b) => b.t.includes("終了 ")).every((b) => !b.endless), JSON.stringify(badges.map((b) => b.endless)));
  await page.getByRole("button", { name: "定期レッスンを登録", exact: true }).click();
  await page.waitForTimeout(400);
  const optVals = async (label) => dlg.getByLabel(label, { exact: true }).locator("option").evaluateAll((os) => os.map((o) => Number(o.value)));
  const so = await optVals("開始時刻"), eo = await optVals("終了時刻");
  check("開始・終了の時刻は5分刻みで選べる（16:05・16:35・16:55 などがある）", [965, 995, 1015].every((m) => so.includes(m)) && [965, 1015].every((m) => eo.includes(m)) && so.every((m) => m % 5 === 0));
  check("期間：「無期限」が最初から選ばれていて、説明文が出る（「無期限：常に1年先まで、自動で予定が入ります。やめるときは「この定期を終了」か、削除の「この回以降」を使います。」）。終了日の欄は出ない",
    await dlg.getByRole("radio", { name: "無期限" }).isChecked() && ((await dlg.getByTestId("term-note").textContent()) ?? "").trim() === "無期限：常に1年先まで、自動で予定が入ります。やめるときは「この定期を終了」か、削除の「この回以降」を使います。" && await dlg.getByLabel("終了日", { exact: true }).count() === 0);
  await dlg.getByLabel("生徒名（必須）").fill("5分 テスト");
  await dlg.getByLabel("会場費（円）").fill("3000");
  await dlg.getByLabel("開始時刻", { exact: true }).selectOption(String(10 * 60 + 5));
  await dlg.getByLabel("終了時刻", { exact: true }).selectOption(String(10 * 60 + 35));
  let req = page.waitForRequest((r) => /rpc\/create_lesson/.test(r.url()));
  await dlg.getByRole("button", { name: "1年分を確認" }).click();
  let f = (await req).postDataJSON().p_fields;
  check("5分単位で登録できる：10:05〜10:35 がそのまま送られる。無期限は ends_on なし（null）・自動延長あり", f.start_time === "10:05" && f.end_time === "10:35" && f.ends_on === null && f.auto_extend === true, JSON.stringify(f).slice(0, 200));
  await page.waitForTimeout(300);
  // 終了日を決める
  await dlg.getByRole("radio", { name: "終了日を決める" }).check();
  check("「終了日を決める」を選ぶと、終了日の欄が出る（説明文は消える）", await dlg.getByLabel("終了日", { exact: true }).count() === 1 && await dlg.getByTestId("term-note").count() === 0);
  await dlg.getByRole("button", { name: "1年分を確認" }).click();
  check("終了日が空のままでは進めない：「終了日を入れてください」", await dlg.getByText(/終了日を入れてください/).count() === 1);
  await dlg.getByLabel("終了日", { exact: true }).fill("2027-03-31");
  req = page.waitForRequest((r) => /rpc\/create_lesson/.test(r.url()));
  await dlg.getByRole("button", { name: "1年分を確認" }).click();
  f = (await req).postDataJSON().p_fields;
  check("終了日を決めると、ends_on が送られる（2027-03-31）", f.ends_on === "2027-03-31", JSON.stringify(f).slice(0, 160));
  await closeSheet(page);
  // 編集：期間が見える
  const endedLi = items.filter({ hasText: "終了 " }).first();
  if (await endedLi.count()) {
    await endedLi.locator("button").first().click();
    await page.waitForTimeout(400);
    check("編集：終了日がある定期は「終了日を決める」が選ばれ、日付が入っている。「無期限」に切り替えられる", await dlg.getByRole("radio", { name: "終了日を決める" }).isChecked() && (await dlg.getByLabel("終了日", { exact: true }).inputValue()) !== "");
    let up = page.waitForRequest((r) => /rpc\/update_lesson/.test(r.url()));
    await dlg.getByRole("radio", { name: "無期限" }).check();
    if (!(await dlg.getByLabel("会場費（円）").inputValue())) await dlg.getByLabel("会場費（円）").fill("100");
    await dlg.getByRole("button", { name: "保存", exact: true }).click();
    const u = (await up).postDataJSON();
    check("編集で「無期限」にして保存すると、ends_on は null・自動延長あり（update_lesson）", u.p_fields.ends_on === null && u.p_fields.auto_extend === true, JSON.stringify(u.p_fields).slice(0, 160));
  }
  await ctx.close();
}

{
  console.log("--- 管理画面：5分単位の回の位置・幅・ドラッグ");
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  const les = R(3, "10:35", "11:20", "5分 生徒", { category: "lesson", payment: "free", status: "confirmed", lesson_id: 1, parking: 0 });
  const ref = R(3, "10:00", "10:30", "基準 点検", { category: "maint", payment: "free" });
  const rent = R(2, "15:00", "16:00", "一般 貸出", { payment: "paid" });
  await openAdmin(page, url, { reservations: [...RESERVATIONS, les, ref, rent] });
  const PXM = 20 / 15;
  const bb = async (id) => page.locator(`[data-item="${id}"]`).boundingBox();
  const a = await bb(ref.id), b = await bb(les.id);
  check("5分単位の回（10:35〜11:20）が、正しい位置（基準の 10:00 から 35分＝46.7px）・幅（45分＝60px）で描かれる", Math.abs(b.x - a.x - 35 * PXM) < 1.5 && Math.abs(b.width - (45 * PXM - 2)) < 1.5, `dx=${(b.x - a.x).toFixed(1)} w=${b.width.toFixed(1)}`);
  const ghost = page.getByTestId("move-ghost");
  const drag = async (id, dx) => {
    const r = await bb(id), x = r.x + r.width / 2, y = r.y + r.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 12, y, { steps: 2 }); await page.mouse.move(x + dx, y, { steps: 6 });
    const t = (await ghost.textContent().catch(() => "")) ?? "";
    await page.keyboard.press("Escape"); await page.mouse.up(); await page.waitForTimeout(300);
    return t;
  };
  const tL = await drag(les.id, 14);
  check("ドラッグの吸い付き：定期レッスンの回は5分単位（10:35 を約14px＝10.5分動かすと、10分 → 10:45-11:30）", tL.includes("10:45-11:30"), tL);
  const tR = await drag(rent.id, 14);
  check("一般貸出などは、今までどおり15分単位（15:00 を約14px動かすと、15分 → 15:15-16:15）", tR.includes("15:15-16:15"), tR);
  await ctx.close();
}

{
  console.log("--- 一般の画面：5分単位のレッスンの前後");
  // 部屋Aに 11:00〜11:35 の定期レッスン、前後の余白は5分（11:35〜11:40）。一般の予約は、15分の区切りに合わせて 11:45 から選べる
  const SL = [{ room_id: 1, start_at: t("11:00"), end_at: t("11:35") }];
  const INFO5 = [{ kind: "buffer", room_id: 1, start_at: t("10:55"), end_at: t("11:00") }, { kind: "buffer", room_id: 1, start_at: t("11:35"), end_at: t("11:40") }];
  for (const [label, vp] of [["PC", { width: 1366, height: 900 }], ["スマホ", { width: 380, height: 780 }]]) {
    const { ctx, page } = await open({ viewport: vp }, "/", NOW, INFO5, (pg) => pg.route(/\/rest\/v1\/booked_slots/, (r) => r.fulfill({ json: SL })));
    const bands = await page.locator('[data-track="1"] [data-band]').evaluateAll((els) => els.map((e) => `${e.dataset.band}:${e.dataset.bandStart}-${e.dataset.bandEnd}`).join(" "));
    check(`${label}：5分単位のレッスン（11:00〜11:35・余白5分）の前後は、15分の区切りに外側へ広がる：×は 10:45〜11:45。帯と選べるマスがずれない`, bands.includes(`x:${M("10:45")}-${M("11:45")}`) && bands.includes(`free:${M("11:45")}-`) && bands.includes(`free:${M("10:00")}-${M("10:45")}`), bands);
    const p1 = await pubPoint(page, 1, "11:45");
    await page.mouse.click(p1.x, p1.y);
    await page.waitForTimeout(400);
    const s1 = await sheetTimes(page).catch(() => null);
    check(`${label}：11:45 から選べる（開始 11:45）`, s1?.start === "11:45", s1 ? `${s1.start}〜${s1.end}` : "開かない");
    await closeSheet(page);
    const p0 = await pubPoint(page, 1, "11:30");
    await page.mouse.click(p0.x, p0.y);
    await page.waitForTimeout(400);
    check(`${label}：11:30（×の帯）は選べない`, await page.locator('[role="dialog"]').count() === 0);
    if (label === "PC") {
      await page.waitForTimeout(100);
      await page.locator('[data-track="1"]').scrollIntoViewIfNeeded();
    }
    await ctx.close();
  }
}

// ───────── 定期レッスンの検索と絞り込み ─────────
{
  console.log("--- 定期レッスン：検索・絞り込み");
  check("表記ゆれ：半角カナ・ひらがな・全角英数・大文字小文字がそろう（ﾋﾟｱﾉ／ぴあの／ピアノ、ＡＢｃ／abc）", fold("ﾋﾟｱﾉ") === fold("ぴあの") && fold("ぴあの") === fold("ピアノ") && fold("ＡＢｃ") === fold("abc"));
  check("複数語はAND（山本 花 → 山本 花に一致、山本 太郎 → 一致しない）", matchesAll("山本 花", "山本 花", "ピアノ") && !matchesAll("山本 太郎", "山本 花", "ピアノ"));
  for (const [label, vp, extra] of [["PC", { width: 1366, height: 900 }, {}], ["スマホ", { width: 380, height: 780 }, { isMobile: true, hasTouch: true }]]) {
    const ctx = await browser.newContext({ viewport: vp, locale: "ja-JP", timezoneId: "Asia/Tokyo", ...extra });
    const page = await ctx.newPage();
    await page.clock.setFixedTime(new Date(NOW));
    await openAdmin(page, url);
    await page.getByRole("button", { name: "定期レッスン", exact: true }).click();
    await page.waitForTimeout(500);
    const items = page.getByRole("list", { name: "定期レッスン一覧" }).locator("li");
    const search = page.getByRole("searchbox", { name: "定期レッスンを検索" });
    const count = page.getByTestId("lesson-count");
    const names = async () => (await items.allInnerTexts()).map((t) => t.trim().split(/\s/)[0]);
    const total = await items.count();
    check(`${label}：最初は全件（件数表示「${total}件／全${total}件」）、クリアは出ない`, total >= 4 && (await count.innerText()) === `${total}件／全${total}件` && await page.getByRole("button", { name: "クリア", exact: true }).count() === 0);
    await search.fill("鈴木");
    check(`${label}：名前で絞り込む（鈴木 → 1件）。件数「1件／全${total}件」、クリアが出る`, await items.count() === 1 && (await count.innerText()) === `1件／全${total}件` && await page.getByRole("button", { name: "クリア", exact: true }).count() === 1);
    await search.fill("やまだ");
    check(`${label}：半角カナの名前（ﾔﾏﾀﾞ ｼﾞｭﾆｱ）を、ひらがな（やまだ）で見つけられる`, await items.count() === 1 && (await items.first().innerText()).includes("ヤマダ"));
    await search.fill("ジュニア");
    check(`${label}：半角カナの名前を、全角カタカナ（ジュニア）で見つけられる。表示も全角`, await items.count() === 1);
    await search.fill("ｼﾞｭﾆｱ");
    check(`${label}：半角カナで入れても見つかる`, await items.count() === 1);
    await search.fill("ぴあの");
    const nPiano = await items.count();
    check(`${label}：コース（ﾋﾟｱﾉ／ピアノ初級）を「ぴあの」で見つけられる（2件）`, nPiano === 2);
    await search.fill("ぴあの 初級");
    check(`${label}：複数語は、すべてを含むものだけ（ぴあの 初級 → 1件）`, await items.count() === 1 && (await items.first().innerText()).includes("山本"));
    await search.fill("ｱｲｳ");
    check(`${label}：学校名でも見つかる`, await items.count() === 1);
    await search.fill("三吉");
    check(`${label}：講師名でも見つかる（三吉 → 1件）`, await items.count() === 1);
    await search.fill("");
    // 部屋・曜日・講師
    await page.getByLabel("部屋で絞り込む").selectOption({ label: "部屋：すべて" });
    await page.getByLabel("部屋で絞り込む").selectOption({ label: "M-3" });
    const nRoom = await items.count();
    check(`${label}：部屋で絞り込む（M-3 → ${nRoom}件、全件より少ない）`, nRoom > 0 && nRoom < total, `${nRoom}/${total}`);
    await page.getByLabel("曜日で絞り込む").selectOption({ label: "水曜" });
    check(`${label}：部屋と曜日の両方で絞る（M-3・水 → 2件）`, await items.count() === 2);
    await page.getByLabel("講師で絞り込む").selectOption({ label: "三吉" });
    check(`${label}：講師も加えて絞る（三吉 → 1件）`, await items.count() === 1 && (await items.first().innerText()).includes("鈴木"));
    await page.getByLabel("講師で絞り込む").selectOption({ label: "講師なし" });
    check(`${label}：講師なし（M-3・水・講師なし → 1件）`, await items.count() === 1 && (await items.first().innerText()).includes("旧 定期"));
    await page.getByLabel("曜日で絞り込む").selectOption({ label: "曜日：すべて" });
    check(`${label}：講師なし（M-3・曜日すべて → 2件。ヤマダを含む）`, await items.count() === 2);
    await search.fill("存在しない名前");
    check(`${label}：0件のとき「該当する定期レッスンがありません」`, await items.count() === 1 && (await items.first().innerText()).includes("該当する定期レッスンがありません") && (await count.innerText()).startsWith("0件"));
    await page.getByRole("button", { name: "クリア", exact: true }).click();
    check(`${label}：クリアで、検索も部屋・曜日・講師もすべて外れ、全件に戻る。クリアは消える`,
      await items.count() === total && (await search.inputValue()) === "" && (await page.getByLabel("部屋で絞り込む").inputValue()) === "" && (await page.getByLabel("講師で絞り込む").inputValue()) === "" && await page.getByRole("button", { name: "クリア", exact: true }).count() === 0);
    // 編集のあとも維持
    await search.fill("鈴木");
    await items.first().locator("button").click();
    await page.waitForTimeout(400);
    await page.getByRole("dialog").getByRole("button", { name: "保存", exact: true }).click();
    await page.waitForTimeout(800);
    check(`${label}：編集して保存したあとも、絞り込み（鈴木）が残る`, (await search.inputValue()) === "鈴木" && await items.count() === 1);
    // 固定
    const box = await page.getByTestId("lesson-filter").boundingBox();
    const hdr = await page.locator("header").first().boundingBox();
    const stk = await page.getByTestId("lesson-filter").evaluate((el) => ({ pos: getComputedStyle(el).position, top: parseFloat(getComputedStyle(el).top) }));
    check(`${label}：絞り込み欄は上に固定（sticky）で、位置はヘッダーの下（top ${Math.round(stk.top)}px ≧ ヘッダー ${Math.round(hdr.height)}px）。ヘッダーと重ならない`, stk.pos === "sticky" && stk.top >= hdr.height - 1 && box.y >= hdr.y + hdr.height - 1);
    check(`${label}：絞り込み欄の高さは画面の3割以内（${Math.round(box.height)}px / ${vp.height}px）`, box.height < vp.height * 0.3);
    await ctx.close();
  }
}

await browser.close();
console.log(`\n結果: ${ok} 件OK / ${ng} 件NG`);
process.exit(ng ? 1 : 0);
