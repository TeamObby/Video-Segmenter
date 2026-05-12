import { NextRequest, NextResponse } from "next/server";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import path from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { spawnPython, SCRIPTS_DIR } from "../_lib/spawn-python";

export const runtime = "nodejs";
export const maxDuration = 600;

const SCRIPT = path.join(SCRIPTS_DIR, "export_mp4.py");

interface ExportSegment {
  title: string;
  start: number;
  end: number;
}

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const filePath = form.get("filePath");
  const segmentsJson = form.get("segments");
  const outroField = form.get("outro");

  if (typeof filePath !== "string" || !existsSync(filePath)) {
    return NextResponse.json({ error: `Video not found: ${filePath}` }, { status: 400 });
  }
  if (typeof segmentsJson !== "string") {
    return NextResponse.json({ error: "segments required" }, { status: 400 });
  }

  let segments: ExportSegment[];
  try {
    segments = JSON.parse(segmentsJson);
  } catch {
    return NextResponse.json({ error: "Invalid segments JSON" }, { status: 400 });
  }
  if (!Array.isArray(segments) || segments.length === 0) {
    return NextResponse.json({ error: "No segments" }, { status: 400 });
  }

  let outroPath: string | undefined;
  if (outroField instanceof File && outroField.size > 0) {
    const ext = path.extname(outroField.name) || ".mp4";
    outroPath = path.join(tmpdir(), `clipper-outro-${randomUUID()}${ext}`);
    const buffer = Buffer.from(await outroField.arrayBuffer());
    writeFileSync(outroPath, buffer);
  }

  const outputPath = path.join(tmpdir(), `clipper-export-${randomUUID()}.zip`);

  try {
    const args = [filePath, JSON.stringify(segments), outputPath];
    if (outroPath) args.push(outroPath);
    await spawnPython(SCRIPT, args);

    if (!existsSync(outputPath)) {
      throw new Error("ffmpeg produced no output");
    }
    const data = readFileSync(outputPath);
    return new NextResponse(data, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(data.length),
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 }
    );
  } finally {
    if (outroPath && existsSync(outroPath)) {
      try { unlinkSync(outroPath); } catch {}
    }
    if (existsSync(outputPath)) {
      try { unlinkSync(outputPath); } catch {}
    }
  }
}
