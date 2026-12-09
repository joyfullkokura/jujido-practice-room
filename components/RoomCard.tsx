"use client";
// 予約フォームの一番上の「部屋のカード」：写真1枚（なければプレースホルダ）・日付・部屋名・常設楽器・定員・説明。右に「部屋を変える」
import { useEffect, useState } from "react";
import { fetchRoomPhotos, photoUrl } from "@/lib/photos";
import { fmtDate } from "@/lib/date";
import type { Room } from "@/lib/types";

export default function RoomCard({ room, date, onChangeRoom, onClose }: { room: Room; date: string; onChangeRoom: () => void; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setSrc(null);
    // 部屋紹介のシートと同じ写真の取得（先頭の1枚）。読めない・写真がないときは、プレースホルダのまま
    fetchRoomPhotos(room.id).then((r) => { if (live && r?.length) setSrc(photoUrl(r[0].thumb_path ?? r[0].path)); }, () => {});
    return () => { live = false; };
  }, [room.id]);
  return (
    <div className="flex items-start gap-3" data-testid="room-card">
      {src
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={src} alt={`${room.name}の写真`} width={96} height={72} data-testid="room-card-photo" className="h-[72px] w-24 shrink-0 rounded-sm object-cover" />
        : <div data-testid="room-card-placeholder" aria-hidden className="flex h-[72px] w-24 shrink-0 items-center justify-center rounded-sm bg-neutral-100 text-xs text-neutral-400">写真なし</div>}
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-bold leading-tight tabular-nums">{fmtDate(date)}</h2>
        <p className="mt-1 flex items-center gap-2 text-[15px] font-semibold text-neutral-800">
          <i className="size-2 shrink-0 rounded-xs" style={{ background: room.color }} /><span className="truncate">{room.name}</span>
        </p>
        <p className="mt-0.5 text-sm text-neutral-500">
          {room.capacity ? <span>定員 {room.capacity}人</span> : null}
          {room.capacity && room.instruments ? "　" : null}
          {room.instruments}
        </p>
        {room.description && <p className="mt-0.5 text-sm text-neutral-500">{room.description}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <button type="button" onClick={onClose} className="text-sm text-neutral-500">閉じる</button>
        <button type="button" onClick={onChangeRoom} data-testid="change-room"
          className="h-9 rounded-sm border border-neutral-300 px-2.5 text-sm font-semibold text-neutral-800 active:bg-neutral-100">部屋を変える</button>
      </div>
    </div>
  );
}
