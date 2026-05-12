# SEGMENTER

AI-powered video segmentation tool. Upload an MP4, transcribe the audio, let Claude identify segments, then adjust boundaries manually.

## What it does

1. **Select** your final MP4 from your local filesystem
2. **Configure** how to segment — use the default topic-based prompt or write your own
3. **Transcribe + Segment** — OpenAI Whisper transcribes with word-level timestamps, then Claude identifies segment boundaries
4. **Edit** — adjust segment boundaries in the transcript: split, merge, rename by clicking the title
5. **Export** — two independent paths. Filler segments are excluded by default in both (toggle via checkbox).
   - **FCPXML** — single-track FCPXML (one clip per segment) ready to import into DaVinci Resolve.
   - **Per-segment MP4s** — re-encode each kept segment to its own MP4. Optionally pick a CTA / outro clip from your desktop and it gets appended to every segment. Delivered as a zip.

## Requirements

- Node.js 18+
- Python 3.9+
- FFmpeg (must be in PATH)
- Claude Code CLI (`npm install -g @anthropic-ai/claude-code`)
- OpenAI API key (for Whisper transcription)

## Setup

### 1. Install dependencies

```bash
npm install
```

**macOS / Linux:**

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

**Windows (PowerShell):**

```powershell
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
```

The Next.js API routes auto-detect the venv path for your platform and fall back to the system Python if no venv is present.

### 2. Install FFmpeg

```bash
# macOS
brew install ffmpeg

# Ubuntu/Debian
sudo apt install ffmpeg

# Windows (pick one)
choco install ffmpeg
winget install Gyan.FFmpeg
# or download from https://www.gyan.dev/ffmpeg/builds/ and add bin/ to PATH
```

Verify: `ffmpeg -version` and `ffprobe -version` should both work.

### 3. Install Claude Code CLI

```bash
npm install -g @anthropic-ai/claude-code
```

Verify: `claude --version` should print a version number. Sign in if you haven't already.

### 4. Configure environment

Create a `.env.local` file in the project root:

```
OPENAI_API_KEY=sk-proj-your-key-here
```

| Key | Where to get it |
|-----|----------------|
| `OPENAI_API_KEY` | [platform.openai.com](https://platform.openai.com) |

### 5. Run

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

---

## How it works

- **Transcription** — OpenAI Whisper API (`whisper-1`) with word-level timestamps. Uses your `OPENAI_API_KEY`.
- **Segmentation** — Claude Code CLI (`claude -p`) called as a subprocess. Uses your Claude Code subscription (no separate API key needed).
- **Video processing** — FFmpeg for audio extraction, probing, and per-segment MP4 rendering. Runs locally.
- Video files are read directly from your local filesystem — nothing is uploaded to external storage.
