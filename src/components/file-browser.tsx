"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { TranscriptEntry, SegmentGroup } from "@/lib/types";

interface BrowseEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
}

interface Props {
  onComplete: (
    transcript: TranscriptEntry[],
    segments: SegmentGroup[],
    videoPath: string,
  ) => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

const VIDEO_EXTENSIONS = [".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"];

function isVideo(name: string): boolean {
  return VIDEO_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext));
}

type Phase = "browse" | "transcribing" | "segmenting";
type TxStatus = "extracting_audio" | "chunking_audio" | "transcribing" | "done" | "error";

const DEFAULT_SEGMENT_PROMPT =
  "Segment this video by topic. Each time the speaker shifts to a meaningfully different subject, start a new segment.\n\n" +
  "If there are multiple speakers, also split on speaker changes. " +
  "Label each segment with a short descriptive title summarizing the topic discussed.\n\n" +
  "Any filler content (intros, outros, off-topic banter, technical setup) " +
  "should get its own segment with title prefixed 'Filler – '.";

export default function FileBrowser({ onComplete }: Props) {
  const [dir, setDir] = useState("");
  const [entries, setEntries] = useState<BrowseEntry[]>([]);
  const [parent, setParent] = useState("");
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);

  const [videoPath, setVideoPath] = useState("");
  const [videoName, setVideoName] = useState("");

  const [phase, setPhase] = useState<Phase>("browse");

  const [txStatus, setTxStatus] = useState<TxStatus>("extracting_audio");
  const [txStatusText, setTxStatusText] = useState("");
  const [txProgress, setTxProgress] = useState(0);
  const [txError, setTxError] = useState<string | null>(null);

  // Segment prompt — draft is always editable; refined is filled after AI refinement.
  const [draftPrompt, setDraftPrompt] = useState(DEFAULT_SEGMENT_PROMPT);
  const [refinedPrompt, setRefinedPrompt] = useState("");
  const [activeTab, setActiveTab] = useState<"draft" | "refined">("draft");
  const [refining, setRefining] = useState(false);
  const [refineError, setRefineError] = useState<string | null>(null);
  const [segError, setSegError] = useState<string | null>(null);

  const browse = async (targetDir?: string) => {
    setBrowseLoading(true);
    setBrowseError(null);
    try {
      const params = targetDir ? `?dir=${encodeURIComponent(targetDir)}` : "";
      const res = await fetch(`/api/browse${params}`);
      const data = await res.json();
      if (data.error) setBrowseError(data.error);
      else {
        setDir(data.dir);
        setParent(data.parent);
        setEntries(data.entries || []);
      }
    } catch (e: unknown) {
      setBrowseError(e instanceof Error ? e.message : "Browse failed");
    } finally {
      setBrowseLoading(false);
    }
  };

  useEffect(() => { browse(); }, []);

  const handleFileClick = (entry: BrowseEntry) => {
    if (isVideo(entry.name)) { setVideoPath(entry.path); setVideoName(entry.name); }
  };

  const activePrompt = activeTab === "refined" ? refinedPrompt : draftPrompt;
  const videoSelected = !!videoPath;
  const canSubmit = !!activePrompt.trim();

  const refineDraft = async () => {
    if (!draftPrompt.trim() || refining) return;
    setRefining(true);
    setRefineError(null);
    try {
      const res = await fetch("/api/refine-prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draft: draftPrompt }),
      });
      const ct = res.headers.get("content-type") || "";
      if (!ct.includes("application/json")) {
        const text = (await res.text()).slice(0, 200);
        if (res.status === 404) {
          setRefineError(
            "Refine route not found (404). Restart `npm run dev` so Next picks up the new /api/refine-prompt route.",
          );
        } else {
          setRefineError(`Refine failed (${res.status}): ${text}`);
        }
        return;
      }
      const data = await res.json();
      if (!res.ok || data.error) {
        setRefineError(data.error || `Refine failed (${res.status})`);
      } else {
        setRefinedPrompt(data.refined);
        setActiveTab("refined");
      }
    } catch (e: unknown) {
      setRefineError(e instanceof Error ? e.message : "Refine failed");
    } finally {
      setRefining(false);
    }
  };

  const runSegmentation = async (t: TranscriptEntry[]) => {
    setPhase("segmenting");
    setSegError(null);
    let segs: SegmentGroup[] = [];
    try {
      const res = await fetch("/api/segment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ transcript: t, prompt: activePrompt }),
      });
      const data = await res.json();
      if (data.error) setSegError(data.error);
      else segs = data.segments ?? [];
    } catch (e: unknown) {
      setSegError(e instanceof Error ? e.message : "Segmentation failed");
    }
    onComplete(t, segs, videoPath);
  };

  const startTranscription = async () => {
    setPhase("transcribing");
    setTxStatus("extracting_audio");
    setTxStatusText("Extracting audio from video...");
    setTxProgress(10);
    setTxError(null);

    try {
      const res = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: videoPath }),
      });
      if (!res.body) throw new Error("No response stream");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const raw = line.slice(6).trim();
          if (!raw) continue;
          try {
            const msg = JSON.parse(raw);
            if (msg.error) { setTxStatus("error"); setTxError(msg.error); return; }
            if (msg.status === "extracting_audio") {
              setTxStatus("extracting_audio"); setTxStatusText("Extracting audio..."); setTxProgress(20);
            } else if (msg.status === "audio_extracted") {
              setTxStatusText(`Audio extracted (${msg.size_mb} MB)`); setTxProgress(35);
            } else if (msg.status === "chunking_audio") {
              setTxStatus("chunking_audio"); setTxStatusText("Splitting into chunks..."); setTxProgress(40);
            } else if (msg.status === "chunking_complete") {
              setTxStatusText(`Split into ${msg.chunks} chunks`); setTxProgress(45);
            } else if (msg.status === "transcribing_chunk") {
              setTxStatus("transcribing");
              const pct = msg.total > 1 ? Math.round(45 + (msg.chunk / msg.total) * 45) : 60;
              setTxProgress(pct);
              setTxStatusText(msg.total > 1 ? `Transcribing chunk ${msg.chunk} / ${msg.total}...` : "Transcribing with GPT Speech Model...");
            } else if (msg.status === "done" && msg.transcript) {
              setTxStatus("done"); setTxProgress(100);
              const t: TranscriptEntry[] = msg.transcript;
              const d = typeof msg.duration === "number" && msg.duration > 0 ? msg.duration : t.length > 0 ? t[t.length - 1].end : 0;
              setTxStatusText(`Done — ${t.length} utterances, ${formatTime(d)}`);
              await runSegmentation(t);
            }
          } catch { /* ignore non-JSON */ }
        }
      }
    } catch (e: unknown) {
      setTxStatus("error");
      setTxError(e instanceof Error ? e.message : "Transcription failed");
    }
  };

  const videoFiles = entries.filter((e) => e.type === "file" && isVideo(e.name));
  const dirs = entries.filter((e) => e.type === "directory" && !e.name.startsWith("."));
  const hasRelevantFiles = videoFiles.length > 0 || dirs.length > 0;

  return (
    <div className="max-w-2xl mx-auto">

      {/* ── BROWSE PHASE ── */}
      {phase === "browse" && (
        <>
          <div className="mb-6">
            <h2 className="text-2xl font-bold mb-1">Select File</h2>
            <p className="text-neutral-400 text-sm">Select the final MP4, then configure how to segment.</p>
          </div>

          {/* File input slot */}
          <div className="mb-6">
            <div className={`rounded-xl border-2 p-4 transition-colors ${videoPath ? "border-cyan-500 bg-cyan-950/20" : "border-dashed border-neutral-700 bg-neutral-900/30"}`}>
              <div className="flex items-start justify-between mb-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Input</span>
                {videoPath && <button onClick={() => { setVideoPath(""); setVideoName(""); }} className="text-neutral-500 hover:text-neutral-300 text-xs">✕</button>}
              </div>
              <p className="text-sm font-semibold text-white mb-1">Final MP4</p>
              <p className="text-xs text-neutral-500 mb-3">Final video with mixed audio</p>
              {videoPath ? (
                <div className="flex items-center gap-2"><span className="text-lg">🎬</span><span className="text-xs text-cyan-300 font-mono truncate">{videoName}</span></div>
              ) : (
                <div className="flex items-center gap-2 text-neutral-600"><span className="text-lg">🎬</span><span className="text-xs">No file selected</span></div>
              )}
            </div>
          </div>

          {/* Segment prompt — appears when video selected */}
          {videoSelected && (
            <div className="mb-6 rounded-xl border border-neutral-800 bg-neutral-900/50 p-5">
              <div className="flex items-baseline justify-between mb-3">
                <p className="text-sm font-semibold text-white">Segmentation Prompt</p>
                <p className="text-xs text-neutral-500">
                  {activeTab === "refined" ? "Using refined ✨" : "Using draft"}
                </p>
              </div>

              {/* Tabs */}
              <div className="flex gap-1 mb-3 border-b border-neutral-800">
                <button
                  onClick={() => setActiveTab("draft")}
                  className={`px-3 py-2 text-xs font-medium transition-colors border-b-2 -mb-px ${
                    activeTab === "draft"
                      ? "border-cyan-500 text-white"
                      : "border-transparent text-neutral-500 hover:text-neutral-300"
                  }`}
                >
                  Draft
                </button>
                <button
                  onClick={() => refinedPrompt && setActiveTab("refined")}
                  disabled={!refinedPrompt}
                  className={`px-3 py-2 text-xs font-medium transition-colors border-b-2 -mb-px ${
                    activeTab === "refined"
                      ? "border-cyan-500 text-white"
                      : refinedPrompt
                      ? "border-transparent text-neutral-500 hover:text-neutral-300"
                      : "border-transparent text-neutral-700 cursor-not-allowed"
                  }`}
                >
                  ✨ Refined {refinedPrompt ? "" : "(empty)"}
                </button>
              </div>

              {/* Editable textarea for active tab */}
              {activeTab === "draft" ? (
                <Textarea
                  value={draftPrompt}
                  onChange={(e) => setDraftPrompt(e.target.value)}
                  placeholder="Describe how to segment this video — by topic, by speaker, by caller..."
                  className="min-h-[140px] bg-neutral-950 border-neutral-700 text-white placeholder:text-neutral-600 mb-3 text-sm"
                />
              ) : (
                <Textarea
                  value={refinedPrompt}
                  onChange={(e) => setRefinedPrompt(e.target.value)}
                  className="min-h-[140px] bg-neutral-950 border-cyan-900/40 text-white mb-3 text-sm"
                />
              )}

              {/* Refine button + error */}
              <div className="flex items-center gap-2 mb-4">
                <Button
                  type="button"
                  onClick={refineDraft}
                  disabled={!draftPrompt.trim() || refining}
                  variant="outline"
                  className="bg-neutral-900 border-neutral-700 text-neutral-200 hover:bg-neutral-800 hover:text-white text-xs disabled:opacity-40"
                >
                  {refining ? (
                    <span className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-cyan-500 animate-pulse" />
                      Refining…
                    </span>
                  ) : refinedPrompt ? (
                    "✨ Re-refine draft"
                  ) : (
                    "✨ Refine draft with AI"
                  )}
                </Button>
                <span className="text-xs text-neutral-600">
                  GPT rewrites your draft into a clearer prompt
                </span>
              </div>
              {refineError && (
                <div className="text-red-400 text-xs mb-3 p-2 bg-red-950/20 border border-red-900/30 rounded-lg">
                  {refineError}
                </div>
              )}

              <Button
                onClick={startTranscription}
                disabled={!canSubmit}
                className="w-full bg-cyan-600 hover:bg-cyan-700 text-white font-semibold disabled:opacity-40"
              >
                Transcribe + Segment →
              </Button>
            </div>
          )}

          {!videoSelected && (
            <div className="mb-6">
              <div className="w-full rounded-xl border border-dashed border-neutral-700 px-5 py-3 text-center text-sm text-neutral-600">
                Select a file above to continue
              </div>
            </div>
          )}

          {/* File browser */}
          <div className="border border-neutral-800 rounded-xl overflow-hidden">
            <div className="flex items-center gap-2 px-4 py-2.5 bg-neutral-900/60 border-b border-neutral-800">
              <span className="text-xs text-neutral-500 font-mono truncate flex-1">{dir || "Loading..."}</span>
              {parent && parent !== dir && (
                <button onClick={() => browse(parent)} disabled={browseLoading} className="text-xs text-neutral-400 hover:text-white shrink-0">↑ Up</button>
              )}
            </div>
            {browseError && <div className="text-red-400 text-xs p-4 bg-red-950/20">{browseError}</div>}
            {browseLoading && <div className="text-neutral-500 text-sm py-10 text-center">Loading...</div>}
            {!browseLoading && (
              <div className="divide-y divide-neutral-800/50">
                {dirs.map((entry) => (
                  <button key={entry.path} onClick={() => browse(entry.path)} className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-neutral-800/40 transition-colors text-left">
                    <span className="text-base">📁</span>
                    <span className="flex-1 text-sm text-neutral-300 truncate">{entry.name}</span>
                    <span className="text-neutral-600 text-xs">›</span>
                  </button>
                ))}
                {videoFiles.map((entry) => (
                  <button key={entry.path} onClick={() => handleFileClick(entry)}
                    className={`w-full flex items-center gap-3 px-4 py-2.5 transition-all text-left ${videoPath === entry.path ? "bg-cyan-950/30 hover:bg-cyan-950/50" : "hover:bg-neutral-800/40"}`}>
                    <span className="text-base">🎬</span>
                    <span className="flex-1 text-sm text-white truncate">{entry.name}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      {videoPath === entry.path
                        ? <span className="text-xs text-cyan-400">Selected ✓</span>
                        : <Badge variant="outline" className="text-xs border-cyan-800/50 text-cyan-500 bg-cyan-950/20">MP4</Badge>}
                      {entry.size && <span className="text-xs text-neutral-500">{formatSize(entry.size)}</span>}
                    </div>
                  </button>
                ))}
                {!hasRelevantFiles && <div className="text-neutral-600 text-sm py-10 text-center">No relevant files here</div>}
              </div>
            )}
          </div>
        </>
      )}

      {/* ── TRANSCRIBING PHASE ── */}
      {phase === "transcribing" && (
        <>
          <div className="mb-8">
            <h2 className="text-2xl font-bold mb-1">Transcribing</h2>
            <p className="text-neutral-400 text-sm">Deepgram nova-3 · word-level timestamps</p>
          </div>

          <div className="rounded-xl border border-neutral-800 bg-neutral-900/30 p-5 mb-4">
            <div className="flex items-center gap-3 mb-3">
              <div className={`w-2.5 h-2.5 rounded-full shrink-0 ${txStatus === "done" ? "bg-green-500" : txStatus === "error" ? "bg-red-500" : "bg-cyan-500 animate-pulse"}`} />
              <span className="text-sm text-neutral-200 flex-1">{txStatusText}</span>
            </div>
            {txStatus !== "error" && <Progress value={txProgress} className="h-1.5" />}
            {txStatus === "error" && txError && (
              <div className="text-red-400 text-sm mt-2 p-3 bg-red-950/20 border border-red-900/30 rounded-lg">{txError}</div>
            )}
          </div>

          <div className="rounded-lg border border-neutral-800 px-3 py-2 flex items-center gap-2 text-xs text-neutral-500">
            <span>🎬</span><span className="truncate font-mono">{videoName}</span>
          </div>
        </>
      )}

      {/* ── SEGMENTING PHASE ── */}
      {phase === "segmenting" && (
        <>
          <div className="mb-8">
            <h2 className="text-2xl font-bold mb-1">Segmenting</h2>
            <p className="text-neutral-400 text-sm">Claude is identifying segments based on your prompt...</p>
          </div>
          <div className="rounded-xl border border-neutral-800 bg-neutral-900/30 p-5">
            <div className="flex items-center gap-3">
              <div className="w-2.5 h-2.5 rounded-full bg-cyan-500 animate-pulse shrink-0" />
              <span className="text-sm text-neutral-200">Analyzing transcript...</span>
            </div>
          </div>
          {segError && (
            <div className="text-red-400 text-sm mt-3 p-3 bg-red-950/20 border border-red-900/30 rounded-lg">{segError}</div>
          )}
        </>
      )}
    </div>
  );
}
