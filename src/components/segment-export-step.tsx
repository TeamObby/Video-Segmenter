"use client";

import { useState } from "react";
import { SegmentGroup } from "@/lib/types";

interface Props {
  segments: SegmentGroup[];
  filePath: string;
}

function fmtTime(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, "0")}`;
}

function isFiller(title: string): boolean {
  return /^\s*filler\b/i.test(title);
}

export default function SegmentExportStep({ segments, filePath }: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [includeFiller, setIncludeFiller] = useState(false);
  const [mp4Loading, setMp4Loading] = useState(false);
  const [mp4Error, setMp4Error] = useState<string | null>(null);
  const [outro, setOutro] = useState<File | null>(null);

  const baseName = (filePath.split("/").pop() ?? "output").replace(/\.\w+$/, "");
  const exportable = includeFiller ? segments : segments.filter((s) => !isFiller(s.title));

  const handleExport = async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = exportable.map((s) => ({
        title: s.title,
        start: s.start,
        end: s.end,
      }));

      const res = await fetch("/api/export-fcpxml", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath, segments: payload }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error((e as { error?: string }).error ?? res.statusText);
      }
      const blob = new Blob([await res.text()], { type: "application/xml" });
      const a = Object.assign(document.createElement("a"), {
        href: URL.createObjectURL(blob),
        download: `${baseName}_segmented.fcpxml`,
      });
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleExportMp4 = async () => {
    setMp4Loading(true);
    setMp4Error(null);
    try {
      const payload = exportable.map((s) => ({
        title: s.title,
        start: s.start,
        end: s.end,
      }));
      const form = new FormData();
      form.append("filePath", filePath);
      form.append("segments", JSON.stringify(payload));
      if (outro) form.append("outro", outro);

      const res = await fetch("/api/export-mp4", { method: "POST", body: form });
      if (!res.ok) {
        const e = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error((e as { error?: string }).error ?? res.statusText);
      }
      const blob = await res.blob();
      const a = Object.assign(document.createElement("a"), {
        href: URL.createObjectURL(blob),
        download: `${baseName}_segments.zip`,
      });
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      setMp4Error(e instanceof Error ? e.message : String(e));
    } finally {
      setMp4Loading(false);
    }
  };

  const fillerCount = segments.filter((s) => isFiller(s.title)).length;

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-8">
        <h2 className="text-2xl font-bold mb-1">Export</h2>
        <p className="text-neutral-400 text-sm">
          {exportable.length} clip{exportable.length !== 1 ? "s" : ""} ready to export as a single-track FCPXML.
        </p>
      </div>

      <div className="mb-8 rounded-xl border border-neutral-800 bg-neutral-900/30 overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-neutral-800">
          <span className="text-xs text-neutral-500 uppercase tracking-wider font-medium">Segments</span>
          {fillerCount > 0 && (
            <label className="flex items-center gap-2 text-xs text-neutral-400 cursor-pointer">
              <input
                type="checkbox"
                checked={includeFiller}
                onChange={(e) => setIncludeFiller(e.target.checked)}
                className="accent-cyan-500"
              />
              Include {fillerCount} filler clip{fillerCount !== 1 ? "s" : ""}
            </label>
          )}
        </div>
        <div className="divide-y divide-neutral-800">
          {segments.map((seg, i) => {
            const filler = isFiller(seg.title);
            const willExport = includeFiller || !filler;
            return (
              <div
                key={seg.id}
                className={`flex items-center justify-between px-4 py-3 ${willExport ? "" : "opacity-40"}`}
              >
                <div className="flex items-center gap-3">
                  <span className="text-xs text-neutral-600 font-mono w-5 text-right">{i + 1}</span>
                  <span className={`text-sm ${filler ? "text-neutral-500 italic" : "text-neutral-200"}`}>
                    {seg.title}
                  </span>
                </div>
                <span className="text-xs text-neutral-500 font-mono">
                  {fmtTime(seg.start)} → {fmtTime(seg.end)}
                  <span className="text-neutral-700 ml-2">({Math.round(seg.end - seg.start)}s)</span>
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <button
        onClick={handleExport}
        disabled={loading || !filePath || exportable.length === 0}
        className="w-full flex items-center justify-between px-5 py-4 rounded-xl border border-cyan-500/50 bg-cyan-950/30 hover:bg-cyan-950/50 hover:border-cyan-400 disabled:opacity-40 disabled:cursor-not-allowed transition-all group"
      >
        <div className="text-left">
          <p className="text-sm font-semibold text-cyan-200">Export FCPXML</p>
          <p className="text-xs text-cyan-400/70 mt-0.5">
            {exportable.length} clip{exportable.length !== 1 ? "s" : ""} · single video + audio track · DaVinci Resolve compatible
          </p>
        </div>
        <span className="text-cyan-400 group-hover:text-cyan-200 transition-colors text-lg">
          {loading ? "⏳" : "⬇"}
        </span>
      </button>

      {error && <p className="text-sm text-red-400 mt-3 px-1">{error}</p>}

      <div className="mt-8 pt-8 border-t border-neutral-800">
        <h3 className="text-sm font-medium text-neutral-200 mb-1">Or export per-segment MP4s</h3>
        <p className="text-xs text-neutral-500 mb-4">
          Render one MP4 per kept segment, each with the CTA clip appended at the end. Delivered as a zip.
        </p>

        <label className="block mb-4">
          <span className="text-xs text-neutral-400 mb-1.5 block">CTA / outro clip (optional)</span>
          <input
            type="file"
            accept="video/*"
            onChange={(e) => setOutro(e.target.files?.[0] ?? null)}
            className="block w-full text-sm text-neutral-400 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-medium file:bg-neutral-800 file:text-neutral-300 hover:file:bg-neutral-700 file:cursor-pointer"
          />
          {outro && (
            <p className="text-xs text-neutral-500 mt-2">
              {outro.name} · {(outro.size / 1e6).toFixed(1)} MB
            </p>
          )}
        </label>

        <button
          onClick={handleExportMp4}
          disabled={mp4Loading || !filePath || exportable.length === 0}
          className="w-full flex items-center justify-between px-5 py-4 rounded-xl border border-emerald-500/50 bg-emerald-950/30 hover:bg-emerald-950/50 hover:border-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed transition-all group"
        >
          <div className="text-left">
            <p className="text-sm font-semibold text-emerald-200">
              {mp4Loading ? "Rendering MP4s…" : "Export MP4s (zip)"}
            </p>
            <p className="text-xs text-emerald-400/70 mt-0.5">
              {exportable.length} MP4{exportable.length !== 1 ? "s" : ""}
              {outro ? " · each with CTA appended" : " · no outro"} · re-encoded
            </p>
          </div>
          <span className="text-emerald-400 group-hover:text-emerald-200 transition-colors text-lg">
            {mp4Loading ? "⏳" : "⬇"}
          </span>
        </button>
        {mp4Loading && (
          <p className="text-xs text-neutral-500 mt-2 px-1">
            Re-encoding each segment — expect roughly real-time speed per kept second.
          </p>
        )}
        {mp4Error && <p className="text-sm text-red-400 mt-3 px-1">{mp4Error}</p>}
      </div>
    </div>
  );
}
