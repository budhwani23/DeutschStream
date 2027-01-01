# DeutschStream VLC-Pro Zero-Latency Desktop Media Player

A standalone, cross-platform cinema media player combining **VLC-grade playback controls** with **true `0 ms` latency German immersion subtitles** — powered by bundled **`ffmpeg-static`**, **Silero VAD**, **NVIDIA Parakeet TDT 0.6B v2** look-ahead pre-transcription, and authentic **Hochdeutsch (`de-DE`)** pronunciation audio.

## Download Pre-Built Installers (Windows, macOS & Linux)

Download ready-to-run installers directly from **[GitHub Releases](https://github.com/budhwani23/DeutschStream/releases/latest)**:

- **Windows (x64):** `DeutschStream-Setup-*.exe` (NSIS Installer) or `DeutschStream-Portable-*.exe`
- **macOS (Apple Silicon & Intel):** `DeutschStream-*-mac-arm64.dmg` (M1–M4) / `DeutschStream-*-mac-x64.dmg` (Intel)
- **Linux (x64):** `DeutschStream-*-linux-*.AppImage` or `DeutschStream-*-linux-*.deb`

*(All releases: [github.com/budhwani23/DeutschStream/releases](https://github.com/budhwani23/DeutschStream/releases))*

---

## Run or Build From Source

```bash
cd desktop
npm install
npm start
```

### Run Tests
```bash
npm test          # 28-test backend, FFmpeg, media server, TTS & engine suite (~3s)
npm run test:e2e  # 14-test live Electron E2E suite
npm run test:all  # Full 42-test suite
```

### Build Local Platform Installer
```bash
npm run dist:win    # Windows Setup .exe + Portable .exe
npm run dist:mac    # macOS .dmg + .zip (arm64 + x64)
npm run dist:linux  # Linux .AppImage + .deb
```

---

## Features
- **Native Cinema UI:** Full-bleed edge-to-edge canvas, auto-hiding frosted-obsidian OSC, hover-expanding chapter scrubber, dual-column Audio & Subtitles popover, and right-side Up Next playlist inspector.
- **Multi-Track Audio & Subtitle Switcher:** Pick between embedded MKV/MP4 audio tracks (e.g., English vs. German dub / 5.1) and subtitle tracks (including automatic 0 ms AI fallback for Blu-ray PGS / DVD VobSub bitmap tracks).
- **4K HEVC (H.265) / VP9 / AV1 MKV Passthrough:** Remuxes H.264, HEVC (`hvc1`), VP9, and AV1 MKVs with `-c:v copy` (~0% CPU) + NVIDIA NVENC fallback for legacy codecs.
- **200% VLC Audio Boost + 5-Band Equalizer:** Web Audio `GainNode` boost up to `200%` + 5-band EQ (`60Hz–14kHz`) with **Dialogue**, **Cinema**, and **Night** presets.
- **Season Playlist, Auto-Next & Resume Memory:** Auto-discovers natural-sorted sibling episodes (`Ep1 → Ep2 → Ep10`), saves resume positions (`~/.deutschstream/playback-history.json`), and lists Continue Watching on launch.
- **MKV Chapters, Aspect / Crop, Network Streams & Snapshots:** Chapter ticks + chapter menu (`Shift+←`/`Shift+→`), `16:9` / `21:9` / `4:3` / `Fill` crop, HTTP / HLS (`.m3u8`) / RTSP streams, and PNG frame snapshots.
- **Authentic German (`de-DE`) Audio & Learning Loop:** Native German TTS cached locally for 0 ms offline replay, immersion slider (`1%–100%`), hover tooltips (`der/die/das`, phonetics, audio), caption history (`◀`/`▶`), native `0.7x` slow-replay quizzes, Word Summary, and 2-way Chrome SM-2 sync.

## Keyboard Shortcuts
- **`Ctrl+O`** — Open Video(s)
- **`Ctrl+U`** — Open Network Stream URL
- **`Space`** — Play / Pause (keeps current subtitle visible)
- **`←` / `→`** — Seek `-5s` / `+5s`
- **`Shift+←` / `Shift+→`** — Previous / Next MKV Chapter
- **`↑` / `↓`** — Volume Down / Up (up to `200%` boost)
- **`F`** (or double-click video) — Fullscreen
- **`Esc`** — Close open popovers / playlist
