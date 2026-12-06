// 予約フォームの「この端末に覚える」：名前・連絡先・人数を localStorage に置く（サーバーには送らない）
// localStorage が使えない（プライベートモード・無効化など）ときも、エラーにせず「覚えない」だけにする
const KEY = "jujido.booking.v1";

export type Remembered = { name: string; contact: string; people: number; email: string };

function store(): Storage | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

/** 保存済みの内容（なければ null） */
export function loadRemembered(): Remembered | null {
  try {
    const raw = store()?.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    return {
      name: typeof v?.name === "string" ? v.name.slice(0, 50) : "",
      contact: typeof v?.contact === "string" ? v.contact.slice(0, 100) : "",
      email: typeof v?.email === "string" ? v.email.slice(0, 100) : "",
      people: Number.isInteger(v?.people) && v.people >= 1 && v.people <= 200 ? v.people : 1,
    };
  } catch { return null; }
}

export function saveRemembered(v: Remembered): void {
  try { store()?.setItem(KEY, JSON.stringify(v)); } catch { /* 容量いっぱい・使えない：覚えないだけ */ }
}

/** 保存済みの内容を消す */
export function clearRemembered(): void {
  try { store()?.removeItem(KEY); } catch { /* 使えない */ }
}
