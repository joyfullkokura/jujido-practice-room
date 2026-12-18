/** 検索用に、表記の違いをそろえる：半角カナ→全角、全角英数→半角、大文字→小文字、ひらがな→カタカナ（空白は半角1つ） */
export const fold = (s: string | null | undefined): string =>
  (s ?? "").normalize("NFKC").toLowerCase()
    .replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/\s+/g, " ").trim();

/** 空白区切りの語が、対象のすべてに含まれるか（AND）。語が空なら true */
export const matchesAll = (query: string, ...targets: (string | null | undefined)[]): boolean => {
  const words = fold(query).split(" ").filter(Boolean);
  if (!words.length) return true;
  const hay = targets.map(fold).join(" ");
  return words.every((w) => hay.includes(w));
};
