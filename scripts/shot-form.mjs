// 一般の予約フォームのスクリーンショット（モック）。node scripts/shot-form.mjs [url] [photo=1]
import { chromium } from "playwright";
const url = process.argv[2] ?? "http://localhost:3000";
const PHOTO = process.argv[3] !== "0";
const DAY = "2026-11-27", NOW = `${DAY}T09:00:00+09:00`;
const t = (hm) => `${DAY}T${hm}:00+09:00`;
const ROOMS = [
  { id: 1, name: "2階 練習室A", color: "#4f7a87", capacity: 5, description: null, sort_order: 1, instruments: "ドラムセット" },
  { id: 2, name: "2階 練習室B", color: "#8a6474", capacity: 3, description: null, sort_order: 2, instruments: "電子ピアノ" },
];
const SLOTS = [{ room_id: 1, start_at: t("11:00"), end_at: t("12:30") }, { room_id: 1, start_at: t("17:15"), end_at: t("18:45") }];
const INFO = [{ kind: "parking_busy", room_id: null, start_at: t("18:30"), end_at: t("19:30") }];
const b = await chromium.launch();
for (const [name, vp] of [["pc", { width: 1366, height: 800 }], ["sp", { width: 380, height: 760 }]]) {
  const ctx = await b.newContext({ viewport: vp, locale: "ja-JP", timezoneId: "Asia/Tokyo", deviceScaleFactor: 2, ...(name === "sp" ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage(); await page.clock.setFixedTime(new Date(NOW));
  await page.route(/\/rest\/v1\/rpc\/public_lesson_info/, (r) => r.fulfill({ json: INFO }));
  await page.route(/\/rest\/v1\/rpc\/public_config/, (r) => r.fulfill({ json: {} }));
  await page.route(/\/rest\/v1\/rpc\/public_quote/, (r) => r.fulfill({ json: 3300 }));
  await page.route(/\/rest\/v1\/rooms/, (r) => r.fulfill({ json: ROOMS }));
  await page.route(/\/rest\/v1\/booked_slots/, (r) => r.fulfill({ json: SLOTS }));
  await page.route(/\/rest\/v1\/closures/, (r) => r.fulfill({ json: [] }));
  await page.route(/\/rest\/v1\/business_hours/, (r) => r.fulfill({ json: [] }));
  await page.route(/\/rest\/v1\/notices/, (r) => r.fulfill({ json: [] }));
  await page.route(/\/rest\/v1\/room_photos/, (r) => r.fulfill({ json: PHOTO ? [{ id: 1, room_id: 1, kind: "room", path: "p.svg", thumb_path: null, caption: null, sort_order: 1 }] : [] }));
  await page.route(/storage\/v1\/object\/public/, (r) => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="72"><rect width="96" height="72" fill="#c9d6dc"/><rect x="10" y="40" width="76" height="24" fill="#7c93a0"/></svg>' }));
  await page.goto(url, { waitUntil: "networkidle" }); await page.waitForTimeout(800);
  const tr = await page.locator(`[data-track="1"]`).boundingBox();
  name === "sp" ? await page.touchscreen.tap(tr.x + 240, tr.y + tr.height / 2) : await page.mouse.click(tr.x + 240, tr.y + tr.height / 2); await page.waitForTimeout(900);
  await page.screenshot({ path: `screenshots/form-${name}.png` });
  await page.getByRole("dialog").evaluate((d) => { const s = d.querySelector(".overflow-y-auto"); s.scrollTop = s.scrollHeight; });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `screenshots/form-${name}-bottom.png` });
  await ctx.close();
}
await b.close();
