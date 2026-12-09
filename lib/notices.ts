// お知らせ（一般の予約画面の一番上のバナー）。画面に依存しない部分
export const NOTICE_MAX = 40;   // 全角40字まで（DB の制約と同じ）
export type NoticeRow = { id: number; body: string; link_url: string | null; sort_order: number; active: boolean; created_at: string };

/** リンク先は https:// で始まるものだけ（それ以外は、リンクにしない） */
export const safeLink = (u: string | null | undefined): string | null => {
  const s = (u ?? "").trim();
  return /^https:\/\/[^\s<>"]+$/.test(s) && s.length <= 500 ? s : null;
};

/** 入力の検証。問題がなければ null、あれば画面に出す文 */
export function checkNotice(body: string, link: string): string | null {
  const b = body.trim();
  if (!b) return "お知らせの文を入れてください。";
  if (b.length > NOTICE_MAX) return `文は${NOTICE_MAX}字までです。`;
  if (/[<>]/.test(b)) return "「<」「>」は使えません。";
  if (link.trim() && !safeLink(link)) return "リンク先は https:// で始まるものだけ入れられます。";
  return null;
}
