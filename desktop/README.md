# DeutschStream VLC-Pro Zero-Latency Desktop Media Player

A standalone, cross-platform Electron media player combining **VLC-grade playback controls** with **true `0 ms` latency German immersion subtitles** — powered by bundled **`ffmpeg-static`**, **Silero VAD**, and **NVIDIA Parakeet TDT 0.6B v2** look-ahead pre-transcription.

## Quick Start

```bash
cd desktop
npm install
npm start
```

## VLC-Pro Features + Zero-Latency German Immersion
- **Multi-Track Audio & Subtitle Switcher:** Pick between embedded audio tracks (e.g., English vs. German dub / 5.1 / commentary) and embedded subtitle tracks directly in the player bar.
- **4K HEVC (H.265) / VP9 / AV1 MKV Passthrough:** Remuxes H.264, HEVC (`hvc1`), VP9, and AV1 MKVs with `-c:v copy` (~0% CPU) + NVIDIA NVENC fallback for legacy codecs.
- **200% VLC Audio Boost + 5-Band Equalizer:** Web Audio `GainNode` boost up to `200%` + 5-band EQ (`60Hz–14kHz`) with **Movie Dialogue**, **Cinema Bass**, and **Night Mode** presets.
- **Season Playlist, Auto-Next & Resume Memory:** Auto-discovers natural-sorted sibling episodes (`S01E01` → `S01E02`), provides a collapsible Playlist drawer with `⏮`/`⏭`, and resumes movies right where you left off (`~/.deutschstream/playback-history.json`).
- **MKV Chapters, Aspect Ratio / Crop, Network Streams & Snapshots:** Chapter ticks on seekbar + chapter picker (`Shift+←`/`Shift+→`), `16:9` / `21:9 CinemaScope` / `4:3` / `Fill Crop`, **`🌐 URL`** playback for HTTP / HLS (`.m3u8`) / RTSP streams, and **`📷`** PNG frame snapshots.
- **True `0 ms` Look-Ahead Pre-Transcriber (including Blu-ray PGS-only MKVs):** Reads audio 25s ahead of playback via `ffmpeg-static` → Silero VAD timestamps → Parakeet TDT 0.6B v2 → caches `.srt` permanently and lets you **Export `.SRT`**.
- **Native DeutschStream Learning Loop:** Immersion slider (1%–100%), pause-hold hover tooltips (`der/die/das`, **`🔊`** TTS, phonetic guide), caption history arrows (`◀`/`▶` + **↺ Jump Video Here**), native **`0.7x` slow-replay quizzes**, end-of-video Word Summary, and 2-way Chrome SM-2 sync.

## Keyboard Shortcuts
- **`Space`** — Play / Pause (keeps current subtitle visible)
- **`←` / `→`** — Seek `-5s` / `+5s`
- **`Shift+←` / `Shift+→`** — Previous / Next MKV Chapter
- **`↑` / `↓`** — Volume Down / Up (up to `200%` boost!)
- **`F`** (or double-click video) — Native Fullscreen
