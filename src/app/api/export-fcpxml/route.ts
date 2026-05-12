import { NextRequest, NextResponse } from "next/server";
import { existsSync, readFileSync, unlinkSync } from "fs";
import path from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { spawnPython, SCRIPTS_DIR } from "../_lib/spawn-python";

export const runtime = "nodejs";
export const maxDuration = 120;

const SCRIPT = path.join(SCRIPTS_DIR, "export_fcpxml.py");

interface ExportSegment {
  title: string;
  start: number;
  end: number;
}

export async function POST(req: NextRequest) {
  const { filePath, segments } = (await req.json()) as {
    filePath?: string;
    segments?: ExportSegment[];
  };

  if (!filePath || !existsSync(filePath)) {
    return NextResponse.json({ error: `Video not found: ${filePath}` }, { status: 400 });
  }
  if (!Array.isArray(segments) || segments.length === 0) {
    return NextResponse.json({ error: "No segments provided" }, { status: 400 });
  }

  const outputPath = path.join(tmpdir(), `clipper-fcpxml-${randomUUID()}.fcpxml`);

  try {
    await spawnPython(SCRIPT, [filePath, JSON.stringify(segments), outputPath]);
    const xml = readFileSync(outputPath, "utf-8");
    return new NextResponse(xml, {
      headers: { "Content-Type": "application/xml; charset=utf-8" },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 }
    );
  } finally {
    if (existsSync(outputPath)) {
      try { unlinkSync(outputPath); } catch {}
    }
  }
}
