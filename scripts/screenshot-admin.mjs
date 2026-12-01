// 管理画面のスクリーンショット（サンプルデータ・DB には触れない）
//   npm run dev を起動した状態で: node scripts/screenshot-admin.mjs <保存先フォルダ> [URL]
import { mkdirSync } from "node:fs";
import { chromium, devices } from "playwright";
import { openAdmin, t } from "./mock-admin.mjs";

const out = process.argv[2] ?? "screenshots";
const url = process.argv[3] ?? "http://localhost:3000";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
for (const [name, opts] of [["pc", { viewport: { width: 1366, height: 900 } }], ["mobile", { ...devices["iPhone 13"], defaultBrowserType: undefined }]]) {
  const ctx = await browser.newContext({ ...opts, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(t("15:20")));
  await openAdmin(page, url);
  await page.screenshot({ path: `${out}/${name}-1-timeline.png`, fullPage: true });
  await page.locator('[data-item="4"]').click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${name}-2-edit.png` });
  await page.keyboard.press("Escape"); await page.waitForTimeout(400);
  // ホールの一般貸出（追加楽器・料金）
  const track = page.locator('[data-track="5"]');
  await track.scrollIntoViewIfNeeded();
  await track.evaluate((el) => { el.closest("[data-timeline]").scrollLeft = 520; });
  const b = await track.boundingBox();
  await page.mouse.click(b.x + (16 * 60 - 540) * (20 / 15) + 7, b.y + b.height / 2);
  await page.waitForTimeout(400);
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("予約区分").selectOption("rental");
  await dlg.getByRole("checkbox", { name: /グランドピアノ/ }).check();
  await page.waitForTimeout(500);
  await dlg.getByTestId("price").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${out}/${name}-5-hall-price.png` });
  // 繰り返し（レッスン以外。通常レッスンは「定期レッスン」タブから）
  await dlg.getByLabel("予約区分").selectOption("event");
  await dlg.getByLabel("利用者名・団体名（必須）").fill("生徒 7");
  await dlg.getByLabel("繰り返し", { exact: true }).selectOption("7");
  await dlg.getByLabel("繰り返しの終了日").fill("2026-12-25");
  await dlg.getByRole("button", { name: "登録する日を確認" }).click();
  await page.waitForTimeout(400);
  await dlg.getByTestId("series-plan").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${out}/${name}-6-series.png` });
  await page.keyboard.press("Escape"); await page.waitForTimeout(400);
  await page.getByRole("button", { name: "空き教室検索", exact: true }).click();
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${name}-7-search.png`, fullPage: true });
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("button", { name: "料金・楽器", exact: true }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${name}-8-prices.png`, fullPage: true });
  for (const [tab, file] of [["ダッシュボード", "9-dashboard"], ["売上", "10-sales"], ["レポート", "11-report"]]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${out}/${name}-${file}.png`, fullPage: true });
  }
  await page.getByRole("button", { name: "売上", exact: true }).click();
  await page.getByRole("button", { name: "会場費（定期レッスン）", exact: true }).click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/${name}-20-venue.png`, fullPage: true });
  await page.emulateMedia({ media: "print" });
  await page.screenshot({ path: `${out}/${name}-12-report-print.png`, fullPage: true });
  await page.emulateMedia({ media: "screen" });
  await page.getByRole("button", { name: "一覧・CSV", exact: true }).click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}/${name}-3-list.png`, fullPage: true });
  await page.getByRole("button", { name: "設定", exact: true }).click();
  for (const [sub, file] of [["教室", "4-rooms"], ["営業時間・休業日", "13-hours"], ["変更履歴", "14-history"]]) {
    await page.getByRole("button", { name: sub, exact: true }).click();
    await page.waitForTimeout(600);
    if (sub === "教室") { await page.getByRole("button", { name: "編集" }).nth(4).click(); await page.waitForTimeout(300); }
    await page.screenshot({ path: `${out}/${name}-${file}.png`, fullPage: true });
  }
  // 定期レッスン：一覧・登録（会場費の連動と1年分の確認）・編集
  await page.getByRole("banner").getByRole("button", { name: "定期レッスン", exact: true }).click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}/${name}-15-lessons.png`, fullPage: true });
  await page.getByRole("button", { name: "月末の確定", exact: true }).click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}/${name}-18-month.png`, fullPage: true });
  await page.locator('li[data-lesson="1"] li[data-date="2026-12-11"] >> text=臨時変更').click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/${name}-19-move.png` });
  await page.keyboard.press("Escape"); await page.waitForTimeout(400);
  await page.getByRole("button", { name: "一覧", exact: true }).click();
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "定期レッスンを登録", exact: true }).click();
  await page.waitForTimeout(400);
  const ld = page.getByRole("dialog");
  await ld.getByLabel("生徒名（必須）").fill("佐藤 一郎");
  await ld.getByLabel("講師", { exact: true }).selectOption("三吉");
  await ld.getByLabel("コース").fill("ギター");
  await ld.getByLabel("曜日", { exact: true }).selectOption("5");
  await ld.getByLabel("プラン").selectOption("3");
  await ld.getByLabel("月謝", { exact: true }).fill("18000");
  await ld.getByLabel("会場費（%）").fill("30");
  await ld.getByLabel("駐車場").fill("2");
  await ld.getByRole("button", { name: "1年分を確認" }).click();
  await page.waitForTimeout(500);
  await ld.getByTestId("lesson-plan").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${out}/${name}-16-lesson-new.png` });
  await page.keyboard.press("Escape"); await page.waitForTimeout(400);
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("navigation", { name: "設定の項目" }).getByRole("button", { name: "定期レッスン", exact: true }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/${name}-17-lesson-settings.png`, fullPage: true });
  await ctx.close();
}
await browser.close();
console.log(`保存しました: ${out}`);
