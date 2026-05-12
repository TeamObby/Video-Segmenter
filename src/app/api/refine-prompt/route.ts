import { NextRequest, NextResponse } from "next/server";
import OpenAI from "openai";

export const runtime = "nodejs";
export const maxDuration = 60;

const SYSTEM = `You are a prompt-refinement assistant. The user is writing instructions for an AI that segments a video transcript into topical chunks (each transcript line is one sentence, and the segmenter picks which lines start a new segment).

Rewrite the user's rough draft as a clear, specific prompt that the downstream segmenter will follow. Keep the user's intent exactly — don't invent new criteria. Be concise but specific. Mention concrete signals to split on (topic shift, speaker change, filler, etc.) only if the user's draft implies them.

Output ONLY the refined prompt — no preamble, no markdown, no quotes, no explanation. Plain text only.`;

export async function POST(req: NextRequest) {
  const { draft } = (await req.json()) as { draft?: string };

  if (typeof draft !== "string" || !draft.trim()) {
    return NextResponse.json({ error: "draft is required" }, { status: 400 });
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "OPENAI_API_KEY not set" }, { status: 500 });
  }

  try {
    const client = new OpenAI({ apiKey });
    const completion = await client.chat.completions.create({
      model: "gpt-4o-mini",
      temperature: 0.4,
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: `Draft:\n\n${draft.trim()}` },
      ],
    });
    const refined = completion.choices[0]?.message?.content?.trim() ?? "";
    if (!refined) {
      return NextResponse.json({ error: "Empty refinement" }, { status: 500 });
    }
    return NextResponse.json({ refined });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Refinement failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
