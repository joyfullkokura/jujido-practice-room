// 定期レッスンの回の「削除（3つから選ぶ）」「台数の変更」ダイアログのスクリーンショット（モック）。node scripts/shot-lesson-dialogs.mjs [url]
import { chromium } from "playwright";
import { openAdmin } from "./mock-admin.mjs";
const url = process.argv[2] ?? "http://localhost:3000";
const NOW = "2026-11-27T09:00:00+09:00";
const b = await chromium.launch();
for (const [name, vp] of [["pc", { width: 1366, height: 900 }], ["sp", { width: 380, height: 780 }]]) {
  const ctx = await b.newContext({ viewport: vp, locale: "ja-JP", timezoneId: "Asia/Tokyo", deviceScaleFactor: 2, ...(name === "sp" ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage(); await page.clock.setFixedTime(new Date(NOW));
  await openAdmin(page, url);
  const open = async () => { await page.locator('[data-item="4"]').click(); await page.waitForTimeout(500); };
  await open();
  await page.screenshot({ path: `screenshots/lesson-edit-${name}.png` });
  await page.getByTestId("delete-lesson").click(); await page.waitForTimeout(500);
  const del = page.getByRole("dialog", { name: "定期レッスンの回を削除" });
  await del.locator('input[value="from"]').check(); await page.waitForTimeout(500);
  await page.screenshot({ path: `screenshots/lesson-delete-from-${name}.png` });
  await del.getByRole("button", { name: "やめる" }).click(); await page.waitForTimeout(300);
  await page.keyboard.press("Escape"); await page.waitForTimeout(400);
  page.scopeMock.billed = [];
  await open();
  await page.getByTestId("delete-lesson").click(); await page.waitForTimeout(500);
  await del.locator('input[value="all"]').check(); await page.waitForTimeout(300);
  await del.getByTestId("scope-past").locator("input").check(); await page.waitForTimeout(500);
  await page.screenshot({ path: `screenshots/lesson-delete-all-past-${name}.png` });
  await del.getByRole("button", { name: "やめる" }).click(); await page.waitForTimeout(300);
  await page.getByTestId("change-parking").click(); await page.waitForTimeout(500);
  const par = page.getByRole("dialog", { name: "駐車場の台数を変更" });
  await par.locator('input[value="from"]').check();
  await par.getByLabel("駐車場の台数").fill("8"); await page.waitForTimeout(600);
  await page.screenshot({ path: `screenshots/lesson-parking-${name}.png` });
  await ctx.close();
}
await b.close();
