"use client";
/* eslint-disable @next/next/no-img-element -- 認証つきで取った画像なので最適化の対象外 */

import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { appFetchBlob } from "@/lib/client-api";

export type CardImageRow = { id: string; drive_status: string; drive_error: string | null; image_google_file_id: string | null };

/** 人物ページに、その人の名刺画像を新しい順に並べる。 */
export function CardImages({ cards, name }: { cards: CardImageRow[]; name: string }) {
  if (!cards.length) return null;
  return <div className="border-b p-6"><h2 className="font-black">名刺画像</h2>
    <ul className="mt-3 grid gap-3 sm:grid-cols-2">{cards.map((card) => <li key={card.id}>{card.image_google_file_id ? <CardImage id={card.id} name={name}/> : <p className="rounded-xl bg-[#f3f5f6] p-4 text-sm text-[#5e666c]">画像は保存されていません。{card.drive_error && <span className="mt-1 block text-xs">{card.drive_error}</span>}</p>}</li>)}</ul>
  </div>;
}

function CardImage({ id, name }: { id: string; name: string }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    let active = true, created = "";
    appFetchBlob(`/api/contacts/card-image?id=${encodeURIComponent(id)}`)
      .then((blob) => { if (!active) return; created = URL.createObjectURL(blob); setUrl(created); })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "画像を表示できませんでした。"); });
    return () => { active = false; if (created) URL.revokeObjectURL(created); };
  }, [id]);
  if (error) return <p className="rounded-xl bg-[#f3f5f6] p-4 text-sm text-[#5e666c]">{error}</p>;
  if (!url) return <p className="flex min-h-32 items-center justify-center gap-2 rounded-xl bg-[#f3f5f6] text-sm text-[#5e666c]"><LoaderCircle size={17} className="animate-spin"/>読み込み中…</p>;
  return <>
    <button type="button" className="block w-full rounded-xl bg-[#eef2f4]" aria-label="名刺画像を大きくする" onClick={() => setZoomed(true)}><img src={url} alt={`${name}さんの名刺`} className="mx-auto max-h-56 w-full rounded-xl object-contain"/></button>
    {zoomed && <button type="button" className="fixed inset-0 z-50 grid place-items-center overflow-auto bg-black/85 p-2" aria-label="閉じる" autoFocus onClick={() => setZoomed(false)} onKeyDown={(event) => { if (event.key === "Escape") setZoomed(false); }}><img src={url} alt={`${name}さんの名刺`} className="max-h-full max-w-full object-contain"/></button>}
  </>;
}
