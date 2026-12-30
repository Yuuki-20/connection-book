"use client";
/* eslint-disable @next/next/no-img-element -- 端末内の写真なので最適化の対象外 */

import { type ChangeEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Camera, Check, Images, LoaderCircle, RefreshCw, Save, X } from "lucide-react";
import { BatchCardEditor, type BatchItem, type MergeChoice } from "@/components/batch-card-editor";
import { EventCheck, isEventStale } from "@/components/capture-wizard";
import { buildBatchContact, isUsableWebsite, parseBatchCards } from "@/lib/batch-cards";
import { appFetch, sha256Hex } from "@/lib/client-api";
import { createClientId } from "@/lib/client-crypto";
import { type ContactInput, type DuplicateCandidate, quickContactSchema } from "@/lib/domain";
import { parseGeminiFields } from "@/lib/gemini-ocr";
import { cropCards, prepareBatchImage, rotateImage } from "@/lib/image-processing";
import { buildOcrFeedback } from "@/lib/ocr-feedback";
import { useAppData } from "@/lib/use-app-data";

type Photo = { id: string; key: string; file: File; url: string; status: "waiting" | "reading" | "done" | "failed"; found: number; error: string };
const MAX_PHOTOS = 10;
const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
const PARALLEL_READS = 2;
/** この項目を直したら、登録済みの人かどうかを調べ直す。 */
const identityFields: Array<keyof ContactInput> = ["name", "company", "email", "phone"];
const cardFileName = (index: number) => `business-card-${Date.now()}-${index + 1}.jpg`;
const messageOf = (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback;

export function BatchCapture({ onRestart }: { onRestart: () => void }) {
  const context = useAppData<{ currentEvent: { id: string; name: string; starts_at?: string | null } | null }>("/api/app?view=dashboard");
  const [eventDecision, setEventDecision] = useState<"pending" | "use" | "none">("pending");
  const currentEvent = context.data?.currentEvent ?? null;
  const stale = Boolean(currentEvent && isEventStale(currentEvent.starts_at));
  const eventId = eventDecision === "none" ? null : currentEvent?.id ?? null;
  const waitingForEvent = Boolean(currentEvent && stale && eventDecision === "pending");

  const [photos, setPhotos] = useState<Photo[]>([]);
  const [items, setItems] = useState<BatchItem[]>([]);
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  // 読み取りも保存も時間のかかる処理なので、画面の状態と同じ中身を ref にも持ち、途中でも最新の値を使う。
  const photosRef = useRef<Photo[]>([]);
  const itemsRef = useRef<BatchItem[]>([]);
  const mounted = useRef(true);
  const savingRef = useRef(false);

  function updatePhotos(next: Photo[]) { photosRef.current = next; if (mounted.current) setPhotos(next); }
  function updateItems(next: BatchItem[]) { itemsRef.current = next; if (mounted.current) setItems(next); }
  const patchPhoto = (id: string, patch: Partial<Photo>) => updatePhotos(photosRef.current.map((photo) => photo.id === id ? { ...photo, ...patch } : photo));
  const patchItem = (id: string, patch: Partial<BatchItem>) => updateItems(itemsRef.current.map((item) => item.id === id ? { ...item, ...patch } : item));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const { url } of [...photosRef.current, ...itemsRef.current]) URL.revokeObjectURL(url);
    };
  }, []);

  const reading = photos.some((photo) => photo.status === "waiting" || photo.status === "reading");
  const pending = items.filter((item) => item.status !== "excluded" && item.status !== "saved");
  const saved = items.filter((item) => item.status === "saved");
  const unfinished = reading || pending.length > 0;
  useEffect(() => {
    if (!unfinished) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unfinished]);

  function addPhotos(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    event.target.value = ""; // 同じ写真をもう一度選んでも反応するように
    const messages = new Set<string>();
    const added: Photo[] = [];
    for (const file of files) {
      const key = `${file.name}:${file.size}:${file.lastModified}`;
      if (!file.type.startsWith("image/") || file.size > MAX_PHOTO_BYTES) { messages.add("画像でないもの、25MBを超えるものは外しました。"); continue; }
      if ([...photosRef.current, ...added].some((photo) => photo.key === key)) { messages.add("同じ写真は1回だけ読み取ります。"); continue; }
      if (photosRef.current.length + added.length >= MAX_PHOTOS) { messages.add(`一度に扱える写真は${MAX_PHOTOS}枚までです。残りは、保存してからもう一度選んでください。`); break; }
      added.push({ id: createClientId(), key, file, url: URL.createObjectURL(file), status: "waiting", found: 0, error: "" });
    }
    setNotice([...messages].join(" "));
    updatePhotos([...photosRef.current, ...added]);
    startReading();
  }

  function startReading() {
    while (mounted.current && photosRef.current.filter((photo) => photo.status === "reading").length < PARALLEL_READS) {
      const next = photosRef.current.find((photo) => photo.status === "waiting");
      if (!next) return;
      patchPhoto(next.id, { status: "reading", error: "" });
      void readPhoto(next).finally(startReading);
    }
  }

  async function readPhoto(photo: Photo) {
    try {
      const form = new FormData();
      form.set("image", await prepareBatchImage(photo.file), "cards.jpg");
      const cards = parseBatchCards(await appFetch<unknown>("/api/ocr/gemini/batch", { method: "POST", body: form }, { timeoutMs: 115_000 }));
      const images = await cropCards(photo.file, cards);
      // 読んでいる間に写真を外したときは、結果を捨てる。
      if (!mounted.current || !photosRef.current.some(({ id }) => id === photo.id)) return;
      updateItems([...itemsRef.current, ...cards.map((card, index): BatchItem => {
        const contact = buildBatchContact(card.fields);
        return { id: createClientId(), image: images[index], url: URL.createObjectURL(images[index]), baseline: contact, contact, status: "ready", working: false, error: "", issues: {}, duplicates: [], mergeChoice: null, contactId: "", drive: "" };
      })]);
      patchPhoto(photo.id, { status: "done", found: cards.length });
    } catch (cause) {
      patchPhoto(photo.id, { status: "failed", error: messageOf(cause, "この写真を読み取れませんでした。") });
    }
  }

  function removePhoto(id: string) {
    const photo = photosRef.current.find((entry) => entry.id === id);
    if (photo) URL.revokeObjectURL(photo.url);
    updatePhotos(photosRef.current.filter((entry) => entry.id !== id));
  }

  function changeField(item: BatchItem, key: keyof ContactInput, value: string) {
    const recheck = identityFields.includes(key);
    patchItem(item.id, {
      contact: { ...item.contact, [key]: value }, issues: { ...item.issues, [key]: undefined }, error: "",
      ...(recheck ? { duplicates: [], mergeChoice: null } : {}),
      status: item.status === "duplicate" && !recheck ? "duplicate" : "ready",
    });
  }

  async function rotate(item: BatchItem, degrees: 90 | -90) {
    patchItem(item.id, { working: true, error: "" });
    try {
      const image = await rotateImage(item.image, degrees);
      if (!mounted.current) return;
      patchItem(item.id, { image, url: URL.createObjectURL(image), working: false });
      URL.revokeObjectURL(item.url);
    } catch { patchItem(item.id, { working: false, error: "画像を回転できませんでした。" }); }
  }

  async function reread(item: BatchItem) {
    if (isEdited(item) && !window.confirm("手で直した内容が、読み直した内容に置き換わります。読み直しますか？")) return;
    patchItem(item.id, { working: true, error: "" });
    try {
      const form = new FormData();
      form.set("image", item.image, "card.jpg");
      const contact = buildBatchContact(parseGeminiFields(await appFetch<unknown>("/api/ocr/gemini", { method: "POST", body: form }, { timeoutMs: 58_000 })));
      patchItem(item.id, { working: false, status: "ready", baseline: contact, contact, issues: {}, duplicates: [], mergeChoice: null });
    } catch { patchItem(item.id, { working: false, error: "読み直せませんでした。1分ほど待ってからもう一度試すか、手で直してください。" }); }
  }

  async function saveAll() {
    if (savingRef.current) return;
    savingRef.current = true;
    setNotice("");
    const ids = itemsRef.current.filter((item) => item.status !== "excluded" && item.status !== "saved").map(({ id }) => id);
    try {
      // 1人ずつ順番に保存する。同じ人の名刺が2枚混ざっていても、2枚目で「登録済み」と気づける。
      for (const [index, id] of ids.entries()) {
        if (!mounted.current) return;
        setProgress({ done: index, total: ids.length });
        await saveOne(id, index);
      }
    } finally {
      savingRef.current = false;
      if (mounted.current) {
        setProgress(null);
        const left = itemsRef.current.filter((item) => item.status !== "excluded" && item.status !== "saved");
        if (left.length) {
          setNotice(`${left.length}人はまだ保存していません。色のついた枠の名刺を確かめてください。`);
          requestAnimationFrame(() => document.getElementById(`card-${left[0].id}`)?.scrollIntoView({ block: "start" }));
        }
      }
    }
  }

  async function saveOne(id: string, index: number) {
    const item = itemsRef.current.find((entry) => entry.id === id);
    if (!item || item.working) return;
    const parsed = quickContactSchema.safeParse(item.contact);
    const websiteOk = isUsableWebsite(item.contact.website.trim());
    if (!parsed.success || !websiteOk) {
      const issues: BatchItem["issues"] = {};
      for (const issue of parsed.error?.issues ?? []) issues[issue.path[0] as keyof ContactInput] ??= issue.message;
      if (!websiteOk) issues.website ??= "URLの形式を確認してください（分からなければ空欄でかまいません）";
      patchItem(id, { status: "failed", error: "直すところがあります。", issues });
      return;
    }
    const contact = parsed.data;
    patchItem(id, { status: "saving", error: "", issues: {} });
    try {
      if (!item.mergeChoice) {
        const { duplicates } = await appFetch<{ duplicates: DuplicateCandidate[] }>("/api/contacts/duplicates", { method: "POST", body: JSON.stringify({ name: contact.name, company: contact.company, email: contact.email, phone: contact.phone }) });
        const known = duplicates.filter((candidate) => candidate.contactId);
        if (known.length) { patchItem(id, { status: "duplicate", duplicates: known }); return; }
      }
      const form = new FormData();
      form.set("image", new File([item.image], cardFileName(index), { type: "image/jpeg" }));
      form.set("metadata", JSON.stringify({
        contact, classification: "undecided", eventId, rawText: "", ocrCorrected: isEdited(item), imageSha256: await sha256Hex(item.image), quickMode: true,
        merge: item.mergeChoice && item.mergeChoice !== "new" ? item.mergeChoice : null,
      }));
      const result = await appFetch<{ contactId: string; statuses: { drive: string } }>("/api/contacts/register", { method: "POST", body: form }, { timeoutMs: 60_000 });
      patchItem(id, { status: "saved", contactId: result.contactId, drive: result.statuses.drive });
      void appFetch("/api/ocr-feedback", { method: "POST", body: JSON.stringify({ items: buildOcrFeedback(item.baseline, contact) }) }).catch(() => {});
    } catch (cause) {
      patchItem(id, { status: "failed", error: messageOf(cause, "保存できませんでした。もう一度「まとめて保存」を押してください。") });
    }
  }

  if (waitingForEvent && currentEvent) return <EventCheck event={currentEvent} stale={stale} decision={eventDecision} onDecide={setEventDecision}/>;

  if (saved.length > 0 && pending.length === 0 && !reading && !progress) return <BatchDone items={saved} onRestart={onRestart}/>;

  const busy = progress !== null;
  const found = items.filter((item) => item.status !== "excluded").length;
  return <div className="grid gap-4 pb-28">
    {currentEvent && <EventCheck event={currentEvent} stale={stale} decision={eventDecision} onDecide={setEventDecision}/>}
    <section className="card p-5">
      <h1 className="text-xl font-black">名刺をまとめて撮る</h1>
      <p className="mt-2 text-sm leading-6 text-[#5e666c]">1枚の写真に<strong>4〜6枚まで</strong>。重ねず、少し間をあけて、影が入らないように並べてください。10枚なら2〜3回に分けて撮ります。</p>
      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        <label className={`btn-primary focus-within:outline focus-within:outline-3 ${busy ? "pointer-events-none opacity-50" : ""}`}><Camera size={19}/>{photos.length ? "続けて撮る" : "カメラで撮る"}<input className="sr-only" type="file" accept="image/*" capture="environment" disabled={busy} onChange={addPhotos}/></label>
        <label className={`btn-secondary focus-within:outline focus-within:outline-3 ${busy ? "pointer-events-none opacity-50" : ""}`}><Images size={19}/>写真から選ぶ（何枚でも）<input className="sr-only" type="file" accept="image/*" multiple disabled={busy} onChange={addPhotos}/></label>
      </div>
      {photos.length > 0 && <ul className="mt-4 grid gap-2">{photos.map((photo, index) => <li key={photo.id} className="flex items-center gap-3 rounded-xl border border-[#dbe1e5] p-2">
        <img src={photo.url} alt={`写真${index + 1}`} className="size-14 rounded-lg object-cover"/>
        <div className="min-w-0 flex-1 text-sm">
          {photo.status === "waiting" && <p>順番待ち</p>}
          {photo.status === "reading" && <p className="flex items-center gap-2 font-bold text-[#0b84d8]"><LoaderCircle size={16} className="animate-spin"/>AIが読み取り中…</p>}
          {photo.status === "done" && (photo.found ? <p className="flex items-center gap-1 font-bold"><Check size={16} className="text-[#0b84d8]"/>名刺が{photo.found}枚見つかりました</p> : <p className="font-bold text-[#7a5200]">名刺が見つかりませんでした。明るい場所で撮り直してください。</p>)}
          {photo.status === "failed" && <p className="font-bold text-[#a93830]">{photo.error}</p>}
          {photo.status === "failed" && <button type="button" className="mt-1 inline-flex min-h-11 items-center gap-1 font-bold text-[#0b84d8]" onClick={() => { patchPhoto(photo.id, { status: "waiting" }); startReading(); }}><RefreshCw size={15}/>もう一度読む</button>}
        </div>
        {(photo.status === "failed" || (photo.status === "done" && !photo.found)) && <button type="button" className="grid size-11 place-items-center text-[#676f75]" aria-label={`写真${index + 1}を外す`} onClick={() => removePhoto(photo.id)}><X size={18}/></button>}
      </li>)}</ul>}
    </section>

    {context.error && <p role="alert" className="grid gap-2 rounded-xl bg-[#fff0ee] p-3 text-sm font-bold text-[#a93830]">「今のイベント」を確認できませんでした。このまま保存すると、イベントなしで記録されてしまうため止めています。<button type="button" className="btn-secondary" onClick={() => void context.reload()}><RefreshCw size={16}/>もう一度確認する</button></p>}
    {notice && <p role="status" className="flex gap-2 rounded-xl border border-[#e8c98a] bg-[#fff8e6] p-3 text-sm font-bold text-[#7a5200]"><AlertTriangle size={18} className="shrink-0"/>{notice}</p>}

    {items.length > 0 && <section>
      <h2 className="text-lg font-black">{found}枚の名刺が見つかりました</h2>
      <p className="mt-1 text-sm text-[#5e666c]">実際の枚数と合っていますか？足りないときは、その名刺だけもう一度撮ると追加できます。画像と文字を見比べて、違うところだけ直してください。</p>
      <ul className="mt-3 grid gap-4">{items.map((item, index) => <BatchCardEditor key={item.id} item={item} number={index + 1} locked={busy}
        onChange={(key, value) => changeField(item, key, value)} onRotate={(degrees) => void rotate(item, degrees)} onReread={() => void reread(item)}
        onExclude={(excluded) => patchItem(item.id, { status: excluded ? "excluded" : "ready", error: "", duplicates: [], mergeChoice: null })}
        onMergeChoice={(mergeChoice: MergeChoice) => patchItem(item.id, { mergeChoice })}/>)}</ul>
    </section>}

    {pending.length > 0 && <div className="fixed inset-x-0 bottom-[calc(4.9rem+env(safe-area-inset-bottom))] z-30 px-4 md:sticky md:bottom-4 md:px-0">
      <button type="button" className="btn-primary mx-auto flex w-full max-w-xl shadow-lg" disabled={busy || reading || !context.data || pending.some((item) => item.working)} onClick={() => void saveAll()}>
        {busy ? <><LoaderCircle size={18} className="animate-spin"/>{progress.done + 1}/{progress.total}人目を保存中…</> : reading ? <><LoaderCircle size={18} className="animate-spin"/>読み取りが終わるまでお待ちください</> : <><Save size={18}/>{pending.length}人をまとめて保存</>}
      </button>
    </div>}
  </div>;
}

function isEdited(item: BatchItem) {
  return (Object.keys(item.contact) as Array<keyof ContactInput>).some((key) => item.contact[key] !== item.baseline[key]);
}

function BatchDone({ items, onRestart }: { items: BatchItem[]; onRestart: () => void }) {
  const withoutImage = items.filter((item) => item.drive !== "uploaded").length;
  return <section className="card p-6">
    <div className="text-center"><span className="mx-auto grid size-16 place-items-center rounded-full bg-[#e3f2fc] text-[#0b84d8]"><Check size={30}/></span>
      <h1 className="mt-4 text-2xl font-black">{items.length}人を保存しました</h1>
      <p className="mt-2 text-sm text-[#687076]">分類は「登録のみ」です。重要・礼儀の仕分けは、人物ページから行えます。</p></div>
    {withoutImage > 0 && <p role="alert" className="mt-4 rounded-xl bg-[#fff0ee] p-3 text-sm font-bold text-[#a93830]">{withoutImage}人は、名刺画像を保存できませんでした（文字の情報は保存済みです）。設定の Google 接続を確認してください。</p>}
    <ul className="mt-5 divide-y">{items.map((item) => <li key={item.id}><Link href={`/contacts/${item.contactId}`} className="flex min-h-16 items-center gap-3 py-2">
      <img src={item.url} alt="" className="h-12 w-20 rounded-lg border object-cover"/><span className="min-w-0"><strong className="block truncate">{item.contact.name}</strong><span className="block truncate text-xs text-[#687076]">{item.contact.company}</span></span>
    </Link></li>)}</ul>
    <div className="mt-6 grid gap-3 sm:grid-cols-2"><button type="button" className="btn-primary" onClick={onRestart}><Images size={18}/>続けてまとめて撮る</button><Link href="/contacts" className="btn-secondary">人物一覧へ</Link></div>
  </section>;
}
