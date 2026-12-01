// 教室の写真・入口から2階までの行き方の写真（Storage の公開バケット room-photos ＋ テーブル room_photos）
import { supabase } from "@/lib/supabase";

export const BUCKET = "room-photos";
export const MAX_ROOM_PHOTOS = 8;
export const MAX_GUIDE_PHOTOS = 20;
export const MAX_BYTES = 2 * 1024 * 1024;   // バケットの上限（2MB）
const FULL_SIDE = 1600, THUMB_SIDE = 480;

export type PhotoRow = { id: number; room_id: number | null; kind: "room" | "guide"; path: string; thumb_path: string | null; caption: string | null; sort_order: number };
const COLS = "id, room_id, kind, path, thumb_path, caption, sort_order";

export const photoUrl = (path: string) => supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;

/** 教室の写真（読み込みに失敗したら null） */
export async function fetchRoomPhotos(roomId: number): Promise<PhotoRow[] | null> {
  const { data, error } = await supabase.from("room_photos").select(COLS).eq("kind", "room").eq("room_id", roomId)
    .order("sort_order").order("id").returns<PhotoRow[]>();
  return error ? null : (data ?? []);
}
/** 入口から2階までの行き方（読み込みに失敗したら null） */
export async function fetchGuidePhotos(): Promise<PhotoRow[] | null> {
  const { data, error } = await supabase.from("room_photos").select(COLS).eq("kind", "guide")
    .order("sort_order").order("id").returns<PhotoRow[]>();
  return error ? null : (data ?? []);
}

/** 写真にできないファイルのときのエラー（画面にそのまま出す） */
export class PhotoError extends Error {}
const HEIC_MSG = "この形式の写真（HEIC など）は使えません。iPhone では「写真ライブラリ」から選ぶと、そのまま使えます。JPEG・PNG・WebP の写真を選んでください。";

const isHeic = (f: File) => /heic|heif/i.test(f.type) || /\.(heic|heif)$/i.test(f.name);

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new PhotoError("写真を変換できませんでした。別の写真でお試しください。"))), "image/jpeg", quality));
}
function draw(bmp: ImageBitmap, side: number): HTMLCanvasElement {
  const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  const ctx = c.getContext("2d");
  if (!ctx) throw new PhotoError("写真を変換できませんでした。別の写真でお試しください。");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);   // 透明な PNG は白地に
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

/** アップロード前に縮小する：向きを直して、長辺 1600px（一覧用は 480px）の JPEG にする。読めない形式は PhotoError */
export async function resizePhoto(file: File): Promise<{ full: Blob; thumb: Blob; width: number; height: number }> {
  if (isHeic(file)) throw new PhotoError(HEIC_MSG);
  if (file.type && !/^image\/(jpeg|png|webp)$/i.test(file.type)) throw new PhotoError(HEIC_MSG);
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { throw new PhotoError(HEIC_MSG); }
  try {
    const big = draw(bmp, FULL_SIDE);
    let full = await toBlob(big, 0.82);
    for (const q of [0.7, 0.6, 0.5]) { if (full.size <= MAX_BYTES) break; full = await toBlob(big, q); }
    if (full.size > MAX_BYTES) throw new PhotoError("写真が大きすぎて縮小できませんでした。別の写真でお試しください。");
    const thumb = await toBlob(draw(bmp, THUMB_SIDE), 0.75);
    return { full, thumb, width: big.width, height: big.height };
  } finally { bmp.close(); }
}

/** 写真を縮小して Storage に置き、一覧に加える。失敗したらアップロード済みのファイルを消して PhotoError */
export async function uploadPhoto(file: File, target: { kind: "room"; roomId: number } | { kind: "guide" }, caption: string, sortOrder: number, prefix = ""): Promise<void> {
  const { full, thumb } = await resizePhoto(file);
  const dir = `${prefix}${target.kind === "guide" ? "guide" : `room-${target.roomId}`}`;
  const id = crypto.randomUUID();
  const path = `${dir}/${id}.jpg`, thumbPath = `${dir}/${id}_t.jpg`;
  const opt = { contentType: "image/jpeg", cacheControl: "31536000" };
  const a = await supabase.storage.from(BUCKET).upload(path, full, opt);
  if (a.error) throw new PhotoError(storageMessage(a.error.message));
  const b = await supabase.storage.from(BUCKET).upload(thumbPath, thumb, opt);
  if (b.error) { await supabase.storage.from(BUCKET).remove([path]); throw new PhotoError(storageMessage(b.error.message)); }
  const { error } = await supabase.from("room_photos").insert({
    room_id: target.kind === "room" ? target.roomId : null, kind: target.kind, path, thumb_path: thumbPath, caption: caption.trim() || null, sort_order: sortOrder,
  });
  if (error) {
    await supabase.storage.from(BUCKET).remove([path, thumbPath]);
    throw new PhotoError(error.code === "23514" ? error.message : storageMessage(error.message));
  }
}
const storageMessage = (m: string) =>
  /row-level security|not authorized|unauthorized|permission/i.test(m) ? "写真を保存する権限がありません。管理者でログインしているか確認してください。"
  : /size|too large|exceed/i.test(m) ? "写真が大きすぎます（1枚 2MB まで）。"
  : /mime|type/i.test(m) ? "この形式の写真は使えません。" : `写真を保存できませんでした（${m}）。通信状況を確認して、もう一度お試しください。`;

/** 写真を消す：先にファイルを消し、成功してから一覧の行を消す。失敗したら理由の文を返す（成功は null） */
export async function deletePhoto(p: PhotoRow): Promise<string | null> {
  const files = [p.path, ...(p.thumb_path ? [p.thumb_path] : [])];
  const r = await supabase.storage.from(BUCKET).remove(files);
  if (r.error) return storageMessage(r.error.message);
  const { error } = await supabase.from("room_photos").delete().eq("id", p.id);
  return error ? storageMessage(error.message) : null;
}

/** 並べ替え：この並び順（先頭から 0,1,2…）を保存する。変わった行だけ更新。失敗したら理由の文（成功は null） */
export async function saveOrder(list: PhotoRow[]): Promise<string | null> {
  for (let i = 0; i < list.length; i++) {
    if (list[i].sort_order === i) continue;
    const { error } = await supabase.from("room_photos").update({ sort_order: i }).eq("id", list[i].id);
    if (error) return "並べ替えできませんでした。";
  }
  return null;
}

export async function saveCaption(id: number, caption: string): Promise<string | null> {
  const { error } = await supabase.from("room_photos").update({ caption: caption.trim() || null }).eq("id", id);
  return error ? "説明を保存できませんでした。" : null;
}
