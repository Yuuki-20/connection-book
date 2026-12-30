"use client";
/* eslint-disable @next/next/no-img-element -- 端末内の切り抜き画像なので最適化の対象外 */

import { useId, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Check, LoaderCircle, RotateCcw, RotateCw, ScanSearch, Undo2, X } from "lucide-react";
import type { ContactInput, DuplicateCandidate, MergeMode } from "@/lib/domain";

export type MergeChoice = { targetContactId: string; mode: MergeMode } | "new" | null;
export type BatchItem = {
  id: string; image: Blob; url: string;
  /** AIが読んだままの値。手で直したかどうかの判定に使う。 */
  baseline: ContactInput; contact: ContactInput;
  status: "ready" | "excluded" | "saving" | "duplicate" | "saved" | "failed";
  working: boolean; error: string;
  issues: Partial<Record<keyof ContactInput, string>>;
  duplicates: DuplicateCandidate[]; mergeChoice: MergeChoice;
  contactId: string; drive: string;
};

const mainFields: Array<[keyof ContactInput, string, string]> = [["name", "氏名", "text"], ["company", "会社・団体", "text"], ["role", "部署・役職", "text"], ["email", "メール", "email"], ["phone", "電話", "tel"]];
const moreFields: Array<[keyof ContactInput, string, string]> = [["address", "住所", "text"], ["website", "Web", "url"]];

type Props = {
  item: BatchItem; number: number; locked: boolean;
  onChange: (key: keyof ContactInput, value: string) => void;
  onRotate: (degrees: 90 | -90) => void;
  onReread: () => void;
  onExclude: (excluded: boolean) => void;
  onMergeChoice: (choice: MergeChoice) => void;
};

export function BatchCardEditor({ item, number, locked, onChange, onRotate, onReread, onExclude, onMergeChoice }: Props) {
  const [zoomed, setZoomed] = useState(false);
  const [open, setOpen] = useState(false);
  const formId = useId();
  const showMore = open || Boolean(item.issues.website || item.issues.address || item.issues.notes);
  const disabled = locked || item.working || item.status === "saving";

  if (item.status === "excluded") {
    return <li className="card flex items-center gap-3 p-3 opacity-80">
      <img src={item.url} alt="" className="h-12 w-20 rounded-lg object-cover grayscale"/>
      <p className="min-w-0 flex-1 truncate text-sm">{item.contact.name || "名前なし"}<span className="block text-xs text-[#687076]">登録しません</span></p>
      <button type="button" className="btn-secondary" disabled={locked} onClick={() => onExclude(false)}><Undo2 size={17}/>元に戻す</button>
    </li>;
  }
  if (item.status === "saved") {
    return <li className="card flex items-center gap-3 border-[#b9dcf3] bg-[#f3f9fe] p-3">
      <img src={item.url} alt="" className="h-12 w-20 rounded-lg object-cover"/>
      <p className="min-w-0 flex-1 truncate text-sm font-bold">{item.contact.name}<span className="flex items-center gap-1 text-xs text-[#0b84d8]"><Check size={14}/>保存しました</span></p>
      <Link href={`/contacts/${item.contactId}`} className="text-sm font-bold text-[#0b84d8] underline">見る</Link>
    </li>;
  }

  const field = ([key, label, type]: [keyof ContactInput, string, string]) => {
    const issue = item.issues[key];
    const id = `${formId}-${key}`;
    return <label key={key} className="label" htmlFor={id}>{label}
      <input id={id} type={type} className="field" style={issue ? { borderColor: "#b9382f" } : undefined} value={item.contact[key]} disabled={disabled} autoComplete="off" aria-invalid={Boolean(issue)} aria-describedby={issue ? `${id}-issue` : undefined} onChange={(event) => onChange(key, event.target.value)}/>
      {issue && <span id={`${id}-issue`} className="text-xs text-[#a93830]">{issue}</span>}
    </label>;
  };

  return <li id={`card-${item.id}`} className={`card scroll-mt-20 overflow-hidden ${item.status === "duplicate" ? "border-2 border-[#dc9b35]" : item.status === "failed" ? "border-2 border-[#cf5a50]" : ""}`}>
    <div className="flex items-center justify-between px-4 pt-3"><strong className="text-sm">{number}枚目</strong>{(item.working || item.status === "saving") && <span className="flex items-center gap-1 text-xs font-bold text-[#0b84d8]"><LoaderCircle size={14} className="animate-spin"/>{item.status === "saving" ? "保存中…" : "処理中…"}</span>}</div>
    <button type="button" className="mt-2 block w-full bg-[#eef2f4]" aria-label={zoomed ? "名刺画像を小さくする" : "名刺画像を大きくする"} onClick={() => setZoomed(!zoomed)}>
      <img src={item.url} alt={`${number}枚目の名刺`} className={`mx-auto w-full object-contain ${zoomed ? "" : "max-h-56"}`}/>
    </button>
    <div className="flex flex-wrap gap-2 px-4 pt-3 text-xs font-bold text-[#424b51]">
      <button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-xl border border-[#cad2d7] px-3 disabled:opacity-50" disabled={disabled} onClick={() => onRotate(-90)}><RotateCcw size={15}/>左に回す</button>
      <button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-xl border border-[#cad2d7] px-3 disabled:opacity-50" disabled={disabled} onClick={() => onRotate(90)}><RotateCw size={15}/>右に回す</button>
      <button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-xl border border-[#cad2d7] px-3 disabled:opacity-50" disabled={disabled} onClick={onReread}><ScanSearch size={15}/>この1枚だけ読み直す</button>
      <button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-xl border border-[#cad2d7] px-3 text-[#a93830] disabled:opacity-50" disabled={disabled} onClick={() => onExclude(true)}><X size={15}/>登録しない</button>
    </div>
    {item.error && <p role="alert" className="mx-4 mt-3 flex gap-2 rounded-xl bg-[#fff0ee] p-3 text-sm font-bold text-[#a93830]"><AlertTriangle size={18} className="shrink-0"/>{item.error}</p>}
    {item.status === "duplicate" && <DuplicateChoice item={item} disabled={disabled} onMergeChoice={onMergeChoice}/>}
    <div className="grid gap-3 p-4 md:grid-cols-2">
      {mainFields.map(field)}
      {showMore ? <>{moreFields.map(field)}
        <label className="label md:col-span-2">メモ<textarea className="field min-h-24" value={item.contact.notes} disabled={disabled} onChange={(event) => onChange("notes", event.target.value)}/></label></>
        : <button type="button" className="min-h-11 text-left text-sm font-bold text-[#0b84d8] underline" onClick={() => setOpen(true)}>ほかの項目（住所・Web・メモ）を開く</button>}
    </div>
  </li>;
}

const reasonLabel: Record<DuplicateCandidate["reason"], string> = { email: "メールアドレスが一致", phone: "電話番号が一致", name_company: "氏名と所属が一致" };

/** 登録済みの人だったときの扱いを選ぶ。意味は1枚ずつ撮るときの重複確認と同じ。 */
function DuplicateChoice({ item, disabled, onMergeChoice }: { item: BatchItem; disabled: boolean; onMergeChoice: (choice: MergeChoice) => void }) {
  const name = useId();
  const choice = item.mergeChoice;
  const option = (key: string, checked: boolean, value: MergeChoice, title: string, detail: string, off = false) => <label key={key} className={`flex items-start gap-3 rounded-xl border-2 p-3 ${off ? "opacity-60" : "cursor-pointer"} ${checked ? "border-[#0b84d8] bg-[#edf6fd]" : "border-[#dbe1e5] bg-white"}`}>
    <input type="radio" name={name} className="mt-1 size-4 accent-[#0b84d8]" checked={checked} disabled={disabled || off} onChange={() => onMergeChoice(value)}/>
    <span><strong className="block text-sm">{title}</strong><span className="text-xs text-[#5e666c]">{detail}</span></span>
  </label>;
  return <fieldset className="mx-4 mt-3 grid gap-3 rounded-2xl bg-[#fff6df] p-3">
    <legend className="sr-only">登録済みの人の扱い</legend>
    <p className="text-sm font-bold text-[#7a5200]">登録済みの人かもしれません。どう保存するか選んで、もう一度「まとめて保存」を押してください。</p>
    {item.duplicates.filter((candidate) => candidate.contactId).map((candidate) => {
      const id = candidate.contactId!;
      const chosen = (mode: MergeMode) => choice !== null && choice !== "new" && choice.targetContactId === id && choice.mode === mode;
      return <div key={id} className="grid gap-2">
        <p className="text-sm"><strong>{candidate.contactName}</strong>（{candidate.existing?.company || "所属なし"}）<span className="ml-1 text-xs">{reasonLabel[candidate.reason]}</span></p>
        {option(`${id}-overwrite`, chosen("overwrite"), { targetContactId: id, mode: "overwrite" }, "上書き保存", candidate.canOverwrite === false ? "上書きできるのは、この名刺を登録した人と管理者だけです。" : "今回の名刺の内容で更新します（空欄の項目は登録済みの値を残します）。", candidate.canOverwrite === false)}
        {option(`${id}-append`, chosen("append"), { targetContactId: id, mode: "append" }, "併記して保存", "登録済みの内容はそのままに、違う部分を「別の名刺の情報」としてメモに残します。")}
      </div>;
    })}
    {option("new", choice === "new", "new", "別人として新規登録", "同姓同名など、登録済みの人とは別人の場合に選びます。")}
  </fieldset>;
}
