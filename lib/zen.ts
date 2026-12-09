/** 半角カナ（ﾄﾞﾗﾑ など）を全角（ドラム）に直す。表示用。半角カナ以外の文字は変えない（「2階」の数字・英字はそのまま） */
export const zen = (s: string): string => s.replace(/[\uFF61-\uFF9F]+/g, (m) => m.normalize("NFKC"));
export const zenOpt = (s: string | null | undefined): string | null | undefined => (s == null ? s : zen(s));
