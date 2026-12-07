"""Word timestamps for caption alignment (faster-whisper, MIT-licensed code and weights).

Thin wrapper: it only returns the words Whisper recognised, with their times. Matching them to
the known narration script (fuzzy monotonic alignment, interpolation) and the sync-QA gate live
in TypeScript (src/caption-align.ts, src/sync-qa.ts) so they can be tested without a model.

Usage:
  python tools/align.py --audio voice.wav --lang en|ur [--model small] [--clips 0-4200,4100-9800]

--clips transcribes each window (milliseconds) separately and returns absolute times; used to
re-align sentence by sentence. Output (stdout, JSON, UTF-8):
  {"engine": "faster-whisper", "model": "small", "runtimeMs": 1234,
   "words": [{"word": "...", "startMs": 0, "endMs": 320, "probability": 0.93}, ...]}

Audio is decoded with ffmpeg (FFMPEG_PATH or "ffmpeg") into 16 kHz mono float32, so PyAV is never
used for decoding. Never prints secrets; needs no network once the model is cached
(HF_HOME / ~/.cache/huggingface).
"""
import argparse
import json
import os
import subprocess
import sys
import time

import numpy as np

SAMPLE_RATE = 16000


def decode(path: str) -> np.ndarray:
    ffmpeg = os.environ.get('FFMPEG_PATH') or 'ffmpeg'
    raw = subprocess.run(
        [ffmpeg, '-v', 'error', '-nostdin', '-i', path, '-ac', '1', '-ar', str(SAMPLE_RATE), '-f', 's16le', '-'],
        check=True, capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


FRAME_MS = 10


def energy_db(audio: np.ndarray) -> list:
    """RMS loudness per 10 ms frame in whole dB (floor -90). Used to move word starts that Whisper
    put inside a pause forward to the real speech onset (done in TypeScript)."""
    hop = SAMPLE_RATE * FRAME_MS // 1000
    n = len(audio) // hop
    if n == 0:
        return []
    frames = audio[: n * hop].reshape(n, hop)
    rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    return [int(round(x)) for x in np.maximum(-90.0, 20 * np.log10(rms))]


def parse_clips(spec: str):
    clips = []
    for part in filter(None, spec.split(',')):
        a, b = part.split('-')
        clips.append((int(a), int(b)))
    return clips


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--audio')
    ap.add_argument('--lang', choices=['en', 'ur'])
    ap.add_argument('--model', default=os.environ.get('ALIGN_MODEL') or 'small')
    ap.add_argument('--clips', default='')
    ap.add_argument('--threads', type=int, default=0)
    ap.add_argument('--energy-only', action='store_true', help='only output the loudness envelope (no model)')
    ap.add_argument('--check', action='store_true', help='load (and cache) the model, then exit; used to warm CI')
    args = ap.parse_args()

    if args.check:
        from faster_whisper import WhisperModel
        WhisperModel(args.model, device='cpu', compute_type='int8')
        print(json.dumps({'ok': True, 'model': args.model}))
        return 0
    if not args.audio or not args.lang:
        ap.error('--audio and --lang are required')

    t0 = time.time()
    audio = decode(args.audio)
    if args.energy_only:
        sys.stdout.buffer.write(json.dumps({'frameMs': FRAME_MS, 'energyDb': energy_db(audio)}).encode('utf-8'))
        return 0

    from faster_whisper import WhisperModel

    model = WhisperModel(args.model, device='cpu', compute_type='int8', cpu_threads=args.threads)
    windows = parse_clips(args.clips) or [(0, int(len(audio) * 1000 / SAMPLE_RATE))]
    words = []
    for start_ms, end_ms in windows:
        a = max(0, start_ms * SAMPLE_RATE // 1000)
        b = min(len(audio), max(a + SAMPLE_RATE // 10, end_ms * SAMPLE_RATE // 1000))
        segments, _ = model.transcribe(
            audio[a:b], language=args.lang, word_timestamps=True, beam_size=5,
            condition_on_previous_text=False, vad_filter=False,
        )
        for seg in segments:
            for w in seg.words or []:
                text = (w.word or '').strip()
                if not text:
                    continue
                words.append({
                    'word': text,
                    'startMs': int(round(w.start * 1000)) + start_ms,
                    'endMs': int(round(w.end * 1000)) + start_ms,
                    'probability': round(float(w.probability or 0), 3),
                    **({'clip': [start_ms, end_ms]} if args.clips else {}),
                })
    out = {
        'engine': 'faster-whisper', 'model': args.model, 'runtimeMs': int((time.time() - t0) * 1000),
        'words': words, 'frameMs': FRAME_MS, 'energyDb': energy_db(audio),
    }
    sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False).encode('utf-8'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
