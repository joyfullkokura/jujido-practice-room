// 定期レッスンの検索・絞り込みのスクリーンショット（モック）。node scripts/shot-lesson-search.mjs [url]
import { chromium } from "playwright";
import { openAdmin } from "./mock-admin.mjs";
const url = process.argv[2] ?? "http://localhost:3000";
const NOW = "2026-11-27T09:00:00+09:00";
const b = await chromium.launch();
for (const [name, vp] of [["pc", { width: 1366, height: 800 }], ["sp", { width: 380, height: 780 }]]) {
  const mobile = name === "sp" ? { isMobile: true, hasTouch: true } : {};
  const ctx = await b.newContext({ viewport: vp, locale: "ja-JP", timezoneId: "Asia/Tokyo", deviceScaleFactor: 2, ...mobile });
  const page = await ctx.newPage(); await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  await page.getByRole("button", { name: "定期レッスン", exact: true }).click(); await page.waitForTimeout(500);
  await page.getByRole("searchbox", { name: "定期レッスンを検索" }).fill("ぴあの");
  await page.getByLabel("部屋で絞り込む").selectOption({ label: "M-3" });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `screenshots/lesson-search-${name}.png` });
  await ctx.close();
}
await b.close();
