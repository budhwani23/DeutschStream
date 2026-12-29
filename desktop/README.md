# DeutschStream Zero-Latency Desktop Media Player

A standalone, cross-platform Electron media player with **true `0 ms` subtitle latency** for progressive German immersion — powered by bundled **`ffmpeg-static`**, **Silero VAD**, and **NVIDIA Parakeet TDT 0.6B v2** look-ahead pre-transcription.

## Why `0 ms` Latency?
Instead of capturing speaker audio *after* it plays, DeutschStream Player reads the video file directly from disk and **pre-transcribes 25s audio chunks ahead of playback**:
- Existing sibling `.srt`/`.vtt` files, embedded `.mkv`/`.mp4` tracks (extracted via bundled `ffmpeg-static`), or cached transcripts load instantaneously (`0 ms`, 0% CPU/GPU).
- Uncaptioned videos are pre-transcribed ahead of `video.currentTime` with exact Silero VAD timestamps and cached permanently to `~/.deutschstream/sub-cache/` (and exportable via **Export `.SRT`**).

## Quick Start

```bash
cd desktop
npm install
npm start
```

Or open a video directly from the CLI:
```bash
npx electron . /path/to/movie.mkv
```

## Key Features
- **Universal Format Playback:** Plays `.mp4`, `.webm`, `.mov` natively with HTTP byte-range seeking, and automatically remuxes `.mkv` / `.avi` / AC3 / DTS audio on the fly via bundled `ffmpeg-static`.
- **Look-Ahead Pre-Transcriber (`0 ms`):** Pre-transcribes ahead of playback using **Parakeet TDT 0.6B v2 + Silero VAD** with instant seek preemption and permanent `.srt` caching.
- **Immersion Slider (1%–100%):** Live German word replacement with hover tooltips (`der/die/das`, English translation, **`🔊` TTS pronunciation**, and **English phonetic pronunciation guide**).
- **Pause-Hold & Caption History (`◀` / `▶`):** Pausing (`Space`) keeps the subtitle visible; step backward through earlier lines and click **↺ Jump Video Here** to replay any line.
- **Native `0.7x` Slow-Replay Quizzes & End-of-Video Summary:** Full SM-2 spaced repetition synced both ways with the Chrome extension (`127.0.0.1:47892`).

## Keyboard Shortcuts
- **`Space`** — Play / Pause (keeps current subtitle visible)
- **`←` / `→`** — Seek `-5s` / `+5s`
- **`F`** (or double-click video) — Native Fullscreen
