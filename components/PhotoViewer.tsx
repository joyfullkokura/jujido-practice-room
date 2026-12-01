"use client";
import { useEffect, useRef, useState } from "react";
import BottomSheet from "@/components/BottomSheet";
import { fetchGuidePhotos, fetchRoomPhotos, photoUrl, type PhotoRow } from "@/lib/photos";

/** 写真を横にスワイプで見る（CSS の scroll-snap。点と「2/5」、行き方の写真は説明文つき） */
function Carousel({ photos, alt }: { photos: PhotoRow[]; alt: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [i, setI] = useState(0);
  const onScroll = () => {
    const el = ref.current;
    if (el && el.clientWidth) setI(Math.round(el.scrollLeft / el.clientWidth));
  };
  const cap = photos[i]?.caption;
  return (
    <div data-testid="photo-carousel">
      <div className="relative">
        <div ref={ref} onScroll={onScroll} className="flex snap-x snap-mandatory overflow-x-auto bg-neutral-100 [scrollbar-width:none]" aria-label={`${alt}の写真`} role="group">
          {photos.map((p, n) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={p.id} data-photo={p.id} src={photoUrl(p.path)} alt={p.caption || `${alt} ${n + 1}枚目`} width={1600} height={1200}
              loading={n === 0 ? "eager" : "lazy"} decoding="async" className="aspect-[4/3] w-full shrink-0 snap-center object-cover" />
          ))}
        </div>
        {photos.length > 1 && (
          <p className="absolute right-2 bottom-2 bg-black/60 px-2 py-0.5 text-xs font-semibold text-white tabular-nums" data-testid="photo-count">{i + 1}/{photos.length}</p>
        )}
      </div>
      {photos.length > 1 && (
        <div className="mt-2 flex justify-center gap-1.5" aria-hidden>
          {photos.map((p, n) => <i key={p.id} className={`size-1.5 rounded-full ${n === i ? "bg-neutral-800" : "bg-neutral-300"}`} />)}
        </div>
      )}
      {cap && <p className="mt-2 text-sm" data-testid="photo-caption">{cap}</p>}
    </div>
  );
}

function usePhotos(load: () => Promise<PhotoRow[] | null>) {
  const [photos, setPhotos] = useState<PhotoRow[] | null | undefined>(undefined);   // undefined＝読み込み中、null＝失敗
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setPhotos(undefined);
    load().then((r) => { if (live) setPhotos(r); }, () => { if (live) setPhotos(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n]);
  return { photos, retry: () => setN((x) => x + 1) };
}

function Body({ photos, retry, alt, emptyText }: { photos: PhotoRow[] | null | undefined; retry: () => void; alt: string; emptyText: string }) {
  if (photos === undefined) return <p className="py-10 text-center text-sm text-neutral-500" role="status">写真を読み込み中…</p>;
  if (photos === null) {
    return (
      <div className="py-6 text-center">
        <p className="text-sm text-neutral-700">写真を読み込めませんでした。</p>
        <button type="button" onClick={retry} className="mt-3 h-10 rounded-sm border border-neutral-300 px-4 text-sm font-semibold">再読み込み</button>
      </div>
    );
  }
  if (!photos.length) return <p className="py-6 text-center text-sm text-neutral-500">{emptyText}</p>;
  return <Carousel photos={photos} alt={alt} />;
}

export type RoomInfo = { id: number; name: string; capacity: number | null; description: string | null; instruments?: string | null };

/** 教室名をタップしたとき：写真（スワイプ）・説明・定員・常設楽器 */
export function RoomInfoSheet({ room, onClose }: { room: RoomInfo; onClose: () => void }) {
  const { photos, retry } = usePhotos(() => fetchRoomPhotos(room.id));
  return (
    <BottomSheet onClose={onClose} label={`${room.name}の紹介`}>
      <div className="space-y-4 pt-1">
        <h2 className="text-xl font-bold">{room.name}</h2>
        <Body photos={photos} retry={retry} alt={room.name} emptyText="写真はまだありません" />
        <dl className="grid grid-cols-[5.5rem_1fr] gap-y-2 text-sm">
          <dt className="text-neutral-500">定員</dt><dd className="tabular-nums">{room.capacity ? `${room.capacity}人` : "—"}</dd>
          <dt className="text-neutral-500">常設楽器</dt><dd>{room.instruments || "—"}</dd>
          {room.description && <><dt className="text-neutral-500">説明</dt><dd>{room.description}</dd></>}
        </dl>
        <button type="button" onClick={onClose} className="h-11 w-full rounded-sm border border-neutral-300 text-sm font-semibold">閉じる</button>
      </div>
    </BottomSheet>
  );
}

/** 店の入口から2階までの行き方（写真を順番に） */
export function GuideSheet({ onClose }: { onClose: () => void }) {
  const { photos, retry } = usePhotos(fetchGuidePhotos);
  return (
    <BottomSheet onClose={onClose} label="入口から2階までの行き方">
      <div className="space-y-4 pt-1">
        <h2 className="text-xl font-bold">入口から2階までの行き方</h2>
        <Body photos={photos} retry={retry} alt="行き方" emptyText="写真はまだありません" />
        <button type="button" onClick={onClose} className="h-11 w-full rounded-sm border border-neutral-300 text-sm font-semibold">閉じる</button>
      </div>
    </BottomSheet>
  );
}
