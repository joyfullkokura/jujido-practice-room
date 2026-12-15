// 5分単位の定期レッスンの登録画面・期間（無期限／終了日）・5分単位の回がある日の一般の予約画面のスクリーンショット（モック）。node scripts/shot-030.mjs [url]
import { chromium } from "playwright";
import { openAdmin } from "./mock-admin.mjs";
const url = process.argv[2] ?? "http://localhost:3000";
const DAY = "2026-11-27", NOW = `${DAY}T09:00:00+09:00`;
const t = (hm) => `${DAY}T${hm}:00+09:00`;
const b = await chromium.launch();
for (const [name, vp] of [["pc", { width: 1366, height: 900 }], ["sp", { width: 380, height: 780 }]]) {
  const mobile = name === "sp" ? { isMobile: true, hasTouch: true } : {};
  // 管理画面：5分単位の登録・期間
  let ctx = await b.newContext({ viewport: vp, locale: "ja-JP", timezoneId: "Asia/Tokyo", deviceScaleFactor: 2, ...mobile });
  let page = await ctx.newPage(); await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  await page.getByRole("button", { name: "定期レッスン", exact: true }).click(); await page.waitForTimeout(500);
  await page.getByRole("button", { name: "定期レッスンを登録", exact: true }).click(); await page.waitForTimeout(500);
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("生徒名（必須）").fill("5分 テスト");
  await dlg.getByLabel("開始時刻", { exact: true }).selectOption(String(10 * 60 + 5));
  await dlg.getByLabel("終了時刻", { exact: true }).selectOption(String(10 * 60 + 35));
  await dlg.getByRole("radio", { name: "終了日を決める" }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `screenshots/lesson-register-5min-${name}.png` });
  await dlg.getByRole("radio", { name: "終了日を決める" }).check(); await page.waitForTimeout(200);
  await dlg.getByLabel("終了日", { exact: true }).fill("2027-03-31"); await page.waitForTimeout(200);
  await page.screenshot({ path: `screenshots/lesson-register-until-${name}.png` });
  await ctx.close();
  // 一般の予約画面：5分単位のレッスン（部屋A 11:00〜11:35・余白5分）
  ctx = await b.newContext({ viewport: vp, locale: "ja-JP", timezoneId: "Asia/Tokyo", deviceScaleFactor: 2, ...mobile });
  page = await ctx.newPage(); await page.clock.setFixedTime(new Date(NOW));
  const ROOMS = [{ id: 1, name: "2階 練習室A", color: "#4f7a87", capacity: 5, description: null, sort_order: 1, instruments: "ドラムセット" }, { id: 2, name: "2階 練習室B", color: "#8a6474", capacity: 3, description: null, sort_order: 2, instruments: "電子ピアノ" }];
  await page.route(/\/rest\/v1\/rpc\/public_lesson_info/, (r) => r.fulfill({ json: [{ kind: "buffer", room_id: 1, start_at: t("10:55"), end_at: t("11:00") }, { kind: "buffer", room_id: 1, start_at: t("11:35"), end_at: t("11:40") }] }));
  await page.route(/\/rest\/v1\/rpc\/public_config/, (r) => r.fulfill({ json: {} }));
  await page.route(/\/rest\/v1\/rooms/, (r) => r.fulfill({ json: ROOMS }));
  await page.route(/\/rest\/v1\/booked_slots/, (r) => r.fulfill({ json: [{ room_id: 1, start_at: t("11:00"), end_at: t("11:35") }, { room_id: 2, start_at: t("14:20"), end_at: t("15:05") }] }));
  await page.route(/\/rest\/v1\/(closures|notices|room_photos)/, (r) => r.fulfill({ json: [] }));
  await page.route(/\/rest\/v1\/business_hours/, (r) => r.fulfill({ json: [] }));
  await page.goto(url, { waitUntil: "networkidle" }); await page.waitForTimeout(1200);
  await page.locator('[data-timeline]').evaluate((el) => { el.scrollLeft = 0; });
  await page.screenshot({ path: `screenshots/public-5min-${name}.png` });
  await ctx.close();
}
await b.close();
