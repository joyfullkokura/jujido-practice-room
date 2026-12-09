// 一般の予約画面（○△×・お知らせ）のスクリーンショット（モック）。node scripts/shot-public.mjs [url] [now]
import { chromium } from "playwright";
const url = process.argv[2] ?? "http://localhost:3000";
const DAY = "2026-11-27", NOW = process.argv[3] ?? `${DAY}T09:00:00+09:00`;
const t = (hm) => `${DAY}T${hm}:00+09:00`;
const ROOMS = [
  { id: 1, name: "2階 練習室A", color: "#4f7a87", capacity: 5, description: null, sort_order: 1, instruments: "ドラムセット" },
  { id: 2, name: "2階 練習室B", color: "#8a6474", capacity: 3, description: null, sort_order: 2, instruments: "電子ピアノ" },
  { id: 3, name: "ホール", color: "#444", capacity: 30, description: null, sort_order: 3, instruments: "グランドピアノ" },
];
const SLOTS = [
  { room_id: 1, start_at: t("11:00"), end_at: t("12:30") }, { room_id: 1, start_at: t("17:15"), end_at: t("18:45") },
  { room_id: 2, start_at: t("13:00"), end_at: t("16:00") }, { room_id: 2, start_at: t("10:00"), end_at: t("11:00"), is_maint: true },
];
const INFO = [{ kind: "buffer", room_id: 2, start_at: t("19:30"), end_at: t("20:00") }, { kind: "parking_busy", room_id: null, start_at: t("18:30"), end_at: t("19:30") }];
const NOTICES = JSON.parse(process.env.NOTICES ?? JSON.stringify([
  { id: 1, body: "年末年始（12/29〜1/3）は休業します", link_url: null, sort_order: 1, active: true },
  { id: 2, body: "新しい公式LINEができました。ぜひ友だち追加を", link_url: "https://line.me/R/ti/p/@193zuazn", sort_order: 2, active: true }]));
const b = await chromium.launch();
for (const [name, vp] of [["pc", { width: 1366, height: 800 }], ["sp", { width: 380, height: 760 }]]) {
  const ctx = await b.newContext({ viewport: vp, locale: "ja-JP", timezoneId: "Asia/Tokyo", deviceScaleFactor: 2, ...(name === "sp" ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage(); await page.clock.setFixedTime(new Date(NOW));
  await page.route(/\/rest\/v1\/rpc\/public_lesson_info/, (r) => r.fulfill({ json: INFO }));
  await page.route(/\/rest\/v1\/rpc\/public_config/, (r) => r.fulfill({ json: {} }));
  await page.route(/\/rest\/v1\/rooms/, (r) => r.fulfill({ json: ROOMS }));
  await page.route(/\/rest\/v1\/booked_slots/, (r) => r.fulfill({ json: SLOTS }));
  await page.route(/\/rest\/v1\/closures/, (r) => r.fulfill({ json: [{ id: 1, room_id: null, start_at: t("20:00"), end_at: t("21:00"), reason: "店の都合" }] }));
  await page.route(/\/rest\/v1\/business_hours/, (r) => r.fulfill({ json: [0,1,2,3,4,5,6].map((w) => ({ weekday: w, open_time: w === 5 ? "10:00:00" : "09:30:00", close_time: "21:00:00", is_closed: false })) }));
  await page.route(/\/rest\/v1\/notices/, (r) => r.fulfill({ json: NOTICES }));
  await page.route(/\/rest\/v1\/room_photos|storage/, (r) => r.fulfill({ json: [] }));
  await page.goto(url, { waitUntil: "networkidle" }); await page.waitForTimeout(1500);
  await page.screenshot({ path: `screenshots/public-${name}.png` });
  await ctx.close();
}
await b.close();
