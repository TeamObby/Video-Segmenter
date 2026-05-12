import { NextRequest, NextResponse } from "next/server";
import { execFile } from "child_process";
import { writeFileSync, unlinkSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { SEGMENT_SYSTEM_PROMPT } from "@/prompts/segment-system";

function runClaude(systemPrompt: string, userPrompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    // Write system prompt to a temp file to avoid shell escaping issues on Windows
    const sysFile = join(tmpdir(), `seg-sys-${randomUUID()}.txt`);
    writeFileSync(sysFile, systemPrompt, "utf-8");

    console.log("[segment] System prompt file:", sysFile);
    console.log("[segment] User prompt length:", userPrompt.length, "chars");

    const args = [
      "-p",
      "--output-format", "json",
      "--model", "claude-sonnet-4-20250514",
      "--system-prompt-file", sysFile,
    ];

    const proc = execFile(
      "claude",
      args,
      { timeout: 180_000, maxBuffer: 10 * 1024 * 1024, shell: true },
      (error, stdout, stderr) => {
        // Clean up temp file
        try { unlinkSync(sysFile); } catch {}

        if (error) {
          console.error("[segment] CLI error:", error.message);
          console.error("[segment] stderr:", stderr?.slice(0, 500));
          console.error("[segment] stdout:", stdout?.slice(0, 500));
          return reject(new Error(stderr || error.message));
        }
        console.log("[segment] CLI stdout length:", stdout.length);
        console.log("[segment] CLI stdout preview:", stdout.slice(0, 300));
        try {
          const parsed = JSON.parse(stdout);
          const result = parsed.result ?? "";
          console.log("[segment] Parsed result length:", result.length);
          console.log("[segment] Result preview:", result.slice(0, 300));
          resolve(result);
        } catch {
          console.log("[segment] Could not parse CLI JSON, using raw stdout");
          resolve(stdout);
        }
      }
    );
    proc.stdin?.write(userPrompt);
    proc.stdin?.end();
  });
}

interface TranscriptLine {
  start: number;
  end: number;
  text: string;
}

interface ClaudeSegment {
  id?: number;
  title?: string;
  startLine?: number;
  summary?: string;
}

export async function POST(req: NextRequest) {
  try {
    const { transcript, prompt } = (await req.json()) as {
      transcript?: TranscriptLine[];
      prompt?: string;
    };

    if (!transcript || !prompt) {
      return NextResponse.json(
        { error: "transcript and prompt are required" },
        { status: 400 }
      );
    }

    const transcriptText = transcript
      .map((t, i) => `[LINE ${i}] [${t.start}s-${t.end}s] ${t.text}`)
      .join("\n");

    // Embed JSON format requirement directly in the user message so it can't be lost
    const userMessage =
      `Here is the timestamped transcript:\n\n${transcriptText}\n\n` +
      `Segmentation instructions: ${prompt}\n\n` +
      `IMPORTANT: Your entire response must be a single JSON object: {"segments": [...]}. ` +
      `No markdown, no explanation, no text before or after the JSON.`;

    console.log("[segment] Calling runClaude...");
    const text = await runClaude(SEGMENT_SYSTEM_PROMPT, userMessage);
    console.log("[segment] runClaude returned, text length:", text.length);

    let segments: ClaudeSegment[] = [];
    try {
      const parsed = JSON.parse(text);
      segments = Array.isArray(parsed) ? parsed : parsed.segments || [];
      console.log("[segment] Parsed", segments.length, "segments from JSON");
    } catch (parseErr) {
      console.log("[segment] First JSON.parse failed:", (parseErr as Error).message);
      // Try to extract JSON from markdown code blocks or mixed text
      const codeBlockMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
      const jsonSource = codeBlockMatch ? codeBlockMatch[1].trim() : text;
      const jsonMatch = jsonSource.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const parsed = JSON.parse(jsonMatch[0]);
          segments = Array.isArray(parsed) ? parsed : parsed.segments || [];
          console.log("[segment] Regex fallback found", segments.length, "segments");
        } catch (e2) {
          console.log("[segment] Regex fallback also failed:", (e2 as Error).message);
        }
      } else {
        console.log("[segment] No JSON found in response. Raw text:", text.slice(0, 500));
      }
    }

    // Each transcript line is one sentence, so segments cut cleanly on
    // line boundaries — no mid-line word-level adjustment needed.
    const enriched = segments.map((seg, i) => {
      const startIdx = Math.max(
        0,
        Math.min(seg.startLine ?? 0, transcript.length - 1),
      );
      const endIdx =
        i + 1 < segments.length
          ? Math.max(
              startIdx,
              (segments[i + 1].startLine ?? startIdx + 1) - 1,
            )
          : transcript.length - 1;

      return {
        id: seg.id ?? i + 1,
        title: seg.title ?? `Segment ${i + 1}`,
        startLine: startIdx,
        endLine: endIdx,
        start: transcript[startIdx]?.start ?? 0,
        end: transcript[endIdx]?.end ?? 0,
        summary: seg.summary ?? "",
      };
    });

    return NextResponse.json({ segments: enriched });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Segmentation failed";
    const stack = error instanceof Error ? error.stack : "";
    console.error("[segment] CAUGHT ERROR:", message);
    console.error("[segment] Stack:", stack);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
