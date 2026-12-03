// お店の情報（一般の予約画面で使う）。画面に依存しない純粋な値・関数（テストからも使う）

/** 公式LINEの友だち追加の URL。ここ1か所だけで決める。空にすると、LINE の案内はどこにも出ない */
export const LINE_ADD_URL = "https://line.me/R/ti/p/@193zuazn";

/** 案内に使うリンク。https:// で始まる URL だけを使い、空・空白・それ以外は null（＝案内を出さない） */
export const lineHref = (url: string | null | undefined): string | null => {
  const u = (url ?? "").trim();
  return /^https:\/\/\S+$/.test(u) ? u : null;
};

/**
 * 1人あたりの料金：税込の合計を人数で割って、切り上げる。割り切れないときは exact=false（画面では「約」を付けて、切り上げと分かるようにする）。
 * 人数が1人以下なら null（出さない）
 */
export function perPerson(total: number, people: number): { amount: number; exact: boolean } | null {
  if (!Number.isFinite(total) || !Number.isInteger(people) || people < 2 || total < 0) return null;
  return { amount: Math.ceil(total / people), exact: total % people === 0 };
}
