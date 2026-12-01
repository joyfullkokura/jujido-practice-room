"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_GUIDE_PHOTOS, MAX_ROOM_PHOTOS, PhotoError, deletePhoto, fetchGuidePhotos, fetchRoomPhotos, photoUrl, saveCaption, saveOrder, uploadPhoto, type PhotoRow } from "@/lib/photos";
import { Button, Notice } from "@/components/ui";

/** 写真の追加・削除・並べ替え・説明文（教室ごと／入口から2階までの行き方）。管理者だけが使う */
export default function PhotoManager({ target, title, hint }: { target: { kind: "room"; roomId: number } | { kind: "guide" }; title: string; hint?: string }) {
  const [list, setList] = useState<PhotoRow[] | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const max = target.kind === "guide" ? MAX_GUIDE_PHOTOS : MAX_ROOM_PHOTOS;
  const roomId = target.kind === "room" ? target.roomId : null;

  const load = useCallback(async () => {
    const r = target.kind === "guide" ? await fetchGuidePhotos() : await fetchRoomPhotos(roomId!);
    setList(r);
  }, [target.kind, roomId]);
  useEffect(() => { setList(undefined); load().catch(() => setList(null)); }, [load]);

  async function add(files: FileList | null) {
    if (!files?.length || !list) return;
    setError(""); setBusy(true);
    let n = list.length, next = (list.at(-1)?.sort_order ?? -1) + 1;
    try {
      for (const f of Array.from(files)) {
        if (n >= max) { setError(`写真は${max}枚までです。`); break; }
        await uploadPhoto(f, target, "", next++);
        n++;
      }
    } catch (e) {
      setError(e instanceof PhotoError ? e.message : "写真を保存できませんでした。通信状況を確認して、もう一度お試しください。");
    }
    if (input.current) input.current.value = "";
    await load();
    setBusy(false);
  }
  async function remove(p: PhotoRow) {
    if (!confirm("この写真を削除しますか？")) return;
    setError(""); setBusy(true);
    const m = await deletePhoto(p);
    if (m) setError(m);
    await load();
    setBusy(false);
  }
  async function move(i: number, d: -1 | 1) {
    if (!list) return;
    const l = [...list]; [l[i], l[i + d]] = [l[i + d], l[i]];
    setBusy(true); setError("");
    const m = await saveOrder(l);
    if (m) setError(m);
    await load();
    setBusy(false);
  }
  async function caption(p: PhotoRow, v: string) {
    if ((p.caption ?? "") === v.trim()) return;
    const m = await saveCaption(p.id, v);
    if (m) setError(m); else setList((l) => l?.map((x) => (x.id === p.id ? { ...x, caption: v.trim() || null } : x)));
  }

  return (
    <section className="space-y-3 border-t border-neutral-200 pt-4" data-testid="photo-manager" aria-label={title}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-bold">{title}</h3>
        <span className="text-xs text-neutral-500 tabular-nums">{list ? `${list.length}/${max}枚` : ""}</span>
        <Button className="ml-auto h-9" disabled={busy || !list || list.length >= max} onClick={() => input.current?.click()}>{busy ? "処理中…" : "写真を追加"}</Button>
        {/* iPhone：JPEG・PNG・WebP だけを指定すると、写真ライブラリから選んだ写真は自動で JPEG になる */}
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden aria-label="写真を選ぶ" onChange={(e) => add(e.target.files)} />
      </div>
      {hint && <p className="text-xs text-neutral-500">{hint}</p>}
      {error && <Notice>{error}</Notice>}
      {list === undefined && <p className="text-sm text-neutral-500" role="status">読み込み中…</p>}
      {list === null && <div><Notice>写真の一覧を読み込めませんでした。</Notice><Button className="mt-2" onClick={() => { setList(undefined); load(); }}>再読み込み</Button></div>}
      {list && !list.length && <p className="text-sm text-neutral-500">写真はまだありません</p>}
      {list && list.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2" aria-label="写真の一覧">
          {list.map((p, i) => (
            <li key={p.id} className="flex gap-3 border border-neutral-200 p-2" data-photo-row={p.id}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photoUrl(p.thumb_path ?? p.path)} alt="" width={96} height={72} className="h-18 w-24 shrink-0 bg-neutral-100 object-cover" />
              <div className="min-w-0 flex-1 space-y-2">
                <input aria-label={`${i + 1}枚目の説明`} defaultValue={p.caption ?? ""} maxLength={100} placeholder={target.kind === "guide" ? "例：1. 入口を入って右の階段へ" : "説明（任意）"}
                  onBlur={(e) => caption(p, e.target.value)} className="h-9 w-full rounded-sm border border-neutral-300 px-2 text-sm outline-none focus:border-accent" />
                <div className="flex gap-1.5">
                  <Button className="h-8 px-3" aria-label={`${i + 1}枚目を前へ`} disabled={busy || i === 0} onClick={() => move(i, -1)}>↑</Button>
                  <Button className="h-8 px-3" aria-label={`${i + 1}枚目を後ろへ`} disabled={busy || i === list.length - 1} onClick={() => move(i, 1)}>↓</Button>
                  <Button variant="danger" className="ml-auto h-8 px-3" disabled={busy} onClick={() => remove(p)}>削除</Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
