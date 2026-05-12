#!/usr/bin/env python3
"""Transcribe mono audio files with OpenAI Whisper API (word-level timestamps)."""

import asyncio
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import List, Optional, Tuple

from openai import OpenAI

MAX_WHISPER_FILE_SIZE = 25 * 1024 * 1024  # 25MB upload limit
CHUNK_DURATION_SECONDS = 600  # 10 minutes per chunk
FRAGMENT_TEMPLATE = "chunk-%03d.mp3"
AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wma"}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}


def run_command(cmd: List[str]) -> str:
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or "Command failed")
    return result.stdout.strip()


def get_audio_metadata(audio_path: str) -> tuple[float, float]:
    """Get duration (seconds) and audio stream start_time via ffprobe."""
    output = run_command([
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration:stream=start_time,codec_type",
        "-of", "json",
        audio_path,
    ])
    data = json.loads(output)
    duration = float(data.get("format", {}).get("duration", 0) or 0)
    start_time = 0.0
    for stream in data.get("streams", []):
        if stream.get("codec_type") == "audio":
            val = stream.get("start_time")
            if val and val != "N/A":
                start_time = float(val)
            break
    return (start_time, duration)


def split_audio_if_needed(audio_path: str) -> tuple[List[str], Optional[str]]:
    size = os.path.getsize(audio_path)
    if size <= MAX_WHISPER_FILE_SIZE:
        return [audio_path], None

    print(json.dumps({"status": "chunking_audio"}), flush=True)
    temp_dir = tempfile.mkdtemp(prefix="clipper-chunks-")
    pattern = os.path.join(temp_dir, FRAGMENT_TEMPLATE)
    subprocess.run(
        [
            "ffmpeg", "-i", audio_path,
            "-f", "segment",
            "-segment_time", str(CHUNK_DURATION_SECONDS),
            "-c:a", "libmp3lame", "-b:a", "128k", "-ar", "16000", "-ac", "1",
            pattern, "-y",
        ],
        capture_output=True, check=True,
    )

    chunks = sorted(Path(temp_dir).glob("chunk-*.mp3"))
    if not chunks:
        raise RuntimeError("Chunking produced no files")

    chunk_paths = [str(c) for c in chunks]
    print(json.dumps({"status": "chunking_complete", "chunks": len(chunk_paths)}), flush=True)
    return chunk_paths, temp_dir


def get_chunk_offsets(audio_path: str, num_chunks: int) -> List[float]:
    offsets: List[float] = []
    for i in range(num_chunks):
        target = i * CHUNK_DURATION_SECONDS
        if target == 0:
            offsets.append(0.0)
            continue
        try:
            output = run_command([
                "ffprobe", "-v", "error",
                "-read_intervals", f"{target}%+#1",
                "-show_entries", "packet=pts_time",
                "-select_streams", "a:0",
                "-of", "default=noprint_wrappers=1:nokey=1",
                audio_path,
            ])
            val = output.strip().split("\n")[0]
            offsets.append(float(val) if val and val != "N/A" else float(target))
        except Exception:
            offsets.append(float(target))
    return offsets


# Matches one sentence: any run of non-terminal chars followed by one-or-more
# `.!?` (so "..." and "!?" stay attached), or a trailing fragment without a
# terminal mark.
_SENTENCE_RE = re.compile(r"\S[^.!?]*[.!?]+|\S[^.!?]*$")


def _split_sentences(text: str) -> List[str]:
    return [m.group(0).strip() for m in _SENTENCE_RE.finditer(text) if m.group(0).strip()]


def _partition_words(seg_text: str, seg_words: list) -> List[Tuple[str, list]]:
    """Split a Whisper segment's text into sentences and partition its word
    list across those sentences.

    Strategy: prefer to split on word-level terminal punctuation (Whisper
    usually emits e.g. "you?" as a single word). If the segment text contains
    sentence-ending marks that don't appear in any word, fall back to
    proportional partitioning by word count so we still emit per-sentence
    entries.
    """
    if not seg_words:
        sents = _split_sentences(seg_text)
        return [(s, []) for s in sents] if sents else ([(seg_text, [])] if seg_text else [])

    # Pass 1: word-level grouping by terminal punctuation in the word string.
    groups: List[list] = []
    current: list = []
    for w in seg_words:
        current.append(w)
        stripped = w["word"].strip()
        if stripped and stripped[-1] in ".!?":
            groups.append(current)
            current = []
    if current:
        groups.append(current)

    sentences = _split_sentences(seg_text)

    # If word-level splitting agrees with text-level splitting, prefer the
    # text-level sentences (they preserve original punctuation/casing).
    if len(groups) == len(sentences) and len(groups) > 0:
        return list(zip(sentences, groups))

    # If neither produces a split, treat the whole segment as one sentence.
    if len(sentences) <= 1 and len(groups) <= 1:
        text = sentences[0] if sentences else seg_text.strip()
        return [(text, seg_words)]

    # Fallback: split text into sentences and partition words proportionally
    # by word count. Last sentence gets the remainder so we never lose words.
    if not sentences:
        sentences = [seg_text.strip()]
    word_counts = [max(1, len(s.split())) for s in sentences]
    total_expected = sum(word_counts)
    total_actual = len(seg_words)
    result: List[Tuple[str, list]] = []
    idx = 0
    for i, (sent, count) in enumerate(zip(sentences, word_counts)):
        if i == len(sentences) - 1:
            take = total_actual - idx
        else:
            take = round(count * total_actual / total_expected) if total_expected else count
            take = max(1, min(take, total_actual - idx - (len(sentences) - i - 1)))
        result.append((sent, seg_words[idx:idx + take]))
        idx += take
    return result


def build_transcript_entries(segments: list, words: list, offset: float) -> List[dict]:
    """Build sentence-grained transcript entries from Whisper response.

    Whisper returns segments (rough chunks, often multi-sentence) and words
    (word-level). We re-group words into sentences via terminal punctuation
    (.!?) so each downstream TranscriptEntry is exactly one sentence — this
    guarantees the segmenter can only pick boundaries between sentences.
    """
    entries: List[dict] = []

    for seg in segments:
        seg_start = seg.get("start", 0)
        seg_end = seg.get("end", 0)
        seg_text = seg.get("text", "").strip()

        seg_words = []
        for w in words:
            w_start = w.get("start", 0)
            w_end = w.get("end", 0)
            if w_start >= seg_start - 0.01 and w_end <= seg_end + 0.01:
                seg_words.append({
                    "word": (w.get("word") or "").strip(),
                    "start": round(w_start + offset, 3),
                    "end": round(w_end + offset, 3),
                    "confidence": None,
                })

        for sent_text, sent_words in _partition_words(seg_text, seg_words):
            if sent_words:
                start = sent_words[0]["start"]
                end = sent_words[-1]["end"]
            else:
                start = round(seg_start + offset, 2)
                end = round(seg_end + offset, 2)
            entries.append({
                "start": round(start, 2),
                "end": round(end, 2),
                "text": sent_text,
                "words": sent_words,
            })

    return entries


def transcribe_chunk(client: OpenAI, chunk_path: str, language: Optional[str] = None) -> dict:
    """Call OpenAI Whisper API for a single audio file. Returns parsed response."""
    kwargs = {
        "model": "whisper-1",
        "response_format": "verbose_json",
        "timestamp_granularities": ["word", "segment"],
    }
    if language:
        kwargs["language"] = language

    with open(chunk_path, "rb") as f:
        response = client.audio.transcriptions.create(file=f, **kwargs)

    # response is a Transcription object — convert to dict
    return response.model_dump()


def run_transcription(audio_path: str, audio_offset: float = 0.0) -> None:
    """Main transcription pipeline using OpenAI Whisper API."""
    _, duration = get_audio_metadata(audio_path)
    chunk_paths, chunk_dir = split_audio_if_needed(audio_path)
    total_chunks = len(chunk_paths)
    offsets = get_chunk_offsets(audio_path, total_chunks) if total_chunks > 1 else [0.0]

    client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])
    transcript: List[dict] = []
    detected_language: Optional[str] = None

    try:
        for idx, chunk_path in enumerate(chunk_paths, start=1):
            print(
                json.dumps({"status": "transcribing_chunk", "chunk": idx, "total": total_chunks}),
                flush=True,
            )

            result = transcribe_chunk(client, chunk_path, language=detected_language)

            segments = result.get("segments") or []
            words = result.get("words") or []

            transcript.extend(
                build_transcript_entries(segments, words, offsets[idx - 1] + audio_offset)
            )

            if not detected_language:
                detected_language = result.get("language")
    finally:
        if chunk_dir and os.path.exists(chunk_dir):
            shutil.rmtree(chunk_dir)

    duration = duration if duration > 0 else (transcript[-1]["end"] if transcript else 0)

    print(
        json.dumps(
            {
                "status": "done",
                "transcript": transcript,
                "duration": duration,
                "fps": 0,
                "language": detected_language or "en",
                "model": "openai:whisper-1",
            }
        ),
        flush=True,
    )


def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Usage: transcribe.py <audio_path>"}), flush=True)
        sys.exit(1)

    audio_path = sys.argv[1]

    if not os.path.exists(audio_path):
        print(json.dumps({"error": f"File not found: {audio_path}"}), flush=True)
        sys.exit(1)

    is_video = any(audio_path.lower().endswith(ext) for ext in VIDEO_EXTENSIONS)
    is_audio = any(audio_path.lower().endswith(ext) for ext in AUDIO_EXTENSIONS)

    if not is_audio and not is_video:
        print(json.dumps({"error": "Unsupported file type. Please provide a video (mp4, mov) or audio file (mp3, wav, m4a, etc.)"}), flush=True)
        sys.exit(1)

    if not os.environ.get("OPENAI_API_KEY"):
        print(json.dumps({"error": "OPENAI_API_KEY not set"}), flush=True)
        sys.exit(1)

    extracted_audio_path: Optional[str] = None
    audio_offset = 0.0

    try:
        if is_video:
            audio_start, _ = get_audio_metadata(audio_path)
            audio_offset = audio_start

            print(json.dumps({"status": "extracting_audio"}), flush=True)
            tmp = tempfile.mktemp(suffix=".mp3", prefix="clipper-audio-")
            result = subprocess.run(
                ["ffmpeg", "-i", audio_path, "-vn", "-ar", "16000", "-ac", "1", "-b:a", "128k",
                 "-avoid_negative_ts", "make_zero", tmp, "-y"],
                capture_output=True, text=True,
            )
            if result.returncode != 0:
                print(json.dumps({"error": f"ffmpeg audio extraction failed: {result.stderr.strip()}"}), flush=True)
                sys.exit(1)
            size_mb = round(os.path.getsize(tmp) / (1024 * 1024), 1)
            print(json.dumps({"status": "audio_extracted", "size_mb": size_mb, "audio_offset": audio_offset}), flush=True)
            extracted_audio_path = tmp
            audio_path = tmp

        run_transcription(audio_path, audio_offset=audio_offset)
    except Exception as exc:
        print(json.dumps({"error": str(exc)}), flush=True)
        sys.exit(1)
    finally:
        if extracted_audio_path and os.path.exists(extracted_audio_path):
            os.unlink(extracted_audio_path)


if __name__ == "__main__":
    main()
