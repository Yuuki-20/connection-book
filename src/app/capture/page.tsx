"use client";
import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, ChevronRight, FilePenLine, Images, Inbox, Mail, Zap } from "lucide-react";
import { BatchCapture } from "@/components/batch-capture";
import { CaptureWizard } from "@/components/capture-wizard";
import { useAppData } from "@/lib/use-app-data";

type CaptureMode = "batch" | "quick" | "important" | "courtesy";

function ModeSelector({ onSelect }: { onSelect: (mode: CaptureMode) => void }) {
  const state = useAppData<{ statusSummary: { undecided: number; overdue: number } }>("/api/app?view=bulletin");
  const summary = state.data?.statusSummary;

  return (
    <div className="grid gap-6">
      <section>
        <h1 className="text-2xl font-black tracking-tight">名刺を撮影する</h1>
        <p className="mt-1 text-sm text-[#676f75]">撮影モードを選んでスタート</p>
      </section>

      {summary && (summary.undecided > 0 || summary.overdue > 0) && (
        <section className="grid gap-3 sm:grid-cols-2">
          {summary.undecided > 0 && (
            <Link href="/contacts?classification=undecided" className="flex items-center gap-3 rounded-2xl border border-[#c9cbd9] bg-[#f7f7fb] p-4">
              <span className="grid size-10 place-items-center rounded-xl bg-[#e8e8f0] text-[#575d78]"><Inbox size={20} /></span>
              <span>
                <strong className="text-2xl font-black text-[#575d78]">{summary.undecided}</strong>
                <span className="ml-1 text-xs font-bold text-[#575d78]">未処理の名刺</span>
              </span>
              <ChevronRight size={16} className="ml-auto text-[#575d78] opacity-50" />
            </Link>
          )}
          {summary.overdue > 0 && (
            <Link href="/followups" className="flex items-center gap-3 rounded-2xl border border-[#f0d4a0] bg-[#fff8ec] p-4">
              <span className="grid size-10 place-items-center rounded-xl bg-[#fff4dc] text-[#8b6118]"><AlertTriangle size={20} /></span>
              <span>
                <strong className="text-2xl font-black text-[#8b6118]">{summary.overdue}</strong>
                <span className="ml-1 text-xs font-bold text-[#8b6118]">要対応</span>
              </span>
              <ChevronRight size={16} className="ml-auto text-[#8b6118] opacity-50" />
            </Link>
          )}
        </section>
      )}

      <section className="grid gap-3">
        <button onClick={() => onSelect("batch")} className="card flex items-center gap-4 border-2 border-[#0b84d8] p-5 text-left transition hover:shadow-md">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[#0b84d8] text-white"><Images size={24} /></span>
          <div className="min-w-0 flex-1">
            <h2 className="font-black">まとめて撮る（何枚でも）</h2>
            <p className="mt-0.5 text-xs text-[#676f75]">名刺を並べて1枚の写真に。10枚以上もらったときはこちら。</p>
          </div>
          <ChevronRight size={18} className="shrink-0 text-[#676f75] opacity-50" />
        </button>

        <button onClick={() => onSelect("quick")} className="card flex items-center gap-4 p-5 text-left transition hover:shadow-md">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[#e6f4fd] text-[#0b84d8]"><Zap size={24} /></span>
          <div className="min-w-0 flex-1">
            <h2 className="font-black">保存のみ（クイック）</h2>
            <p className="mt-0.5 text-xs text-[#676f75]">名刺を撮影して素早く保存。メール下書きなし。</p>
          </div>
          <ChevronRight size={18} className="shrink-0 text-[#676f75] opacity-50" />
        </button>

        <button onClick={() => onSelect("important")} className="card flex items-center gap-4 p-5 text-left transition hover:shadow-md">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[#fff1d1] text-[#805813]"><FilePenLine size={24} /></span>
          <div className="min-w-0 flex-1">
            <h2 className="font-black">保存＋下書き作成（重要）</h2>
            <p className="mt-0.5 text-xs text-[#676f75]">名刺を保存し、お礼メールの下書きを作成します。</p>
          </div>
          <ChevronRight size={18} className="shrink-0 text-[#676f75] opacity-50" />
        </button>

        <button onClick={() => onSelect("courtesy")} className="card flex items-center gap-4 p-5 text-left transition hover:shadow-md">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[#e3f2fc] text-[#0b84d8]"><Mail size={24} /></span>
          <div className="min-w-0 flex-1">
            <h2 className="font-black">保存＋お礼送信（礼儀）</h2>
            <p className="mt-0.5 text-xs text-[#676f75]">名刺を保存し、その場でお礼メールを送信します。</p>
          </div>
          <ChevronRight size={18} className="shrink-0 text-[#676f75] opacity-50" />
        </button>
      </section>
    </div>
  );
}

function CapturePageInner() {
  const params = useSearchParams();
  // 「続けて撮影」など、URLでモードが決まっているときは選択画面を飛ばす。
  const initial: CaptureMode | null = params.get("mode") === "batch" ? "batch" : params.get("mode") === "quick" ? "quick" : params.get("classification") === "important" ? "important" : params.get("classification") === "courtesy" ? "courtesy" : null;
  const [mode, setMode] = useState<CaptureMode | null>(initial);
  const [round, setRound] = useState(0);

  if (mode === null) {
    return <ModeSelector onSelect={setMode} />;
  }

  return (
    <div>
      <button onClick={() => setMode(null)} className="mb-4 flex items-center gap-1 text-sm font-bold text-[#676f75] hover:text-[#39444b]">
        ← モード選択に戻る
      </button>
      {mode === "batch"
        ? <BatchCapture key={`batch-${round}`} onRestart={() => setRound((n) => n + 1)} />
        : <CaptureWizard key={`${mode}-${round}`} captureMode={mode} onRestart={() => setRound((n) => n + 1)} />}
    </div>
  );
}

function CapturePageWithUrlMode() {
  const params = useSearchParams();
  const key = `${params.get("mode") ?? ""}:${params.get("classification") ?? ""}`;
  return <CapturePageInner key={key} />;
}

export default function CapturePage() {
  return (
    <Suspense fallback={<div className="card p-8 text-center">撮影画面を準備しています…</div>}>
      <CapturePageWithUrlMode />
    </Suspense>
  );
}
