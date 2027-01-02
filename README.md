# LinguaStream *(formerly DeutschStream)*

Learn **any language** naturally while watching movies, TV shows, or online videos — with a standalone **Cross-Platform Cinema Media Player** supporting **42 language pairs** (`EN`, `DE`, `ES`, `IT`, `UR`, `HI`, `AR`) and a zero-build **Chrome Extension**.

---

## Download Desktop Media Player (Windows, macOS & Linux)

Pre-built installers with bundled `ffmpeg`, custom app icon, and 0 ms multi-language immersion subtitles are published on **[GitHub Releases](https://github.com/budhwani23/DeutschStream/releases/latest)**:

| Platform | Recommended Download | Direct Page |
| :--- | :--- | :--- |
| **Windows (x64)** | `LinguaStream-Setup-*.exe` (Installer) or `LinguaStream-Portable-*.exe` | [Download for Windows](https://github.com/budhwani23/DeutschStream/releases/latest) |
| **macOS (Apple Silicon)** | `LinguaStream-*-mac-arm64.dmg` (M1 / M2 / M3 / M4) | [Download for macOS (arm64)](https://github.com/budhwani23/DeutschStream/releases/latest) |
| **macOS (Intel)** | `LinguaStream-*-mac-x64.dmg` | [Download for macOS (Intel)](https://github.com/budhwani23/DeutschStream/releases/latest) |
| **Linux (x64)** | `LinguaStream-*-linux-*.AppImage` or `.deb` (Ubuntu/Debian) | [Download for Linux](https://github.com/budhwani23/DeutschStream/releases/latest) |

> Browse all releases at **[github.com/budhwani23/DeutschStream/releases](https://github.com/budhwani23/DeutschStream/releases)**.
> Want to run or build from source? See **[desktop/README.md](desktop/README.md)**.

---

## Core Features

- **Any-to-Any (42 Language Pairs):** Pick any **Video Language → Learn Language** across **English, German, Spanish, Italian, Urdu, Hindi, and Arabic** (e.g., `Hindi → English`, `Urdu → English`, `Arabic → German`, `English → Spanish`, `Spanish → English`, `English → Italian`, `English → Arabic`) with full RTL/LTR BiDi isolation.
- **Context-Aware Word-Sense Disambiguation (WSD):** Distinguishes meanings by sentence context (`bank` = financial vs. river bank; Urdu/Hindi `کل`/`कल` = yesterday vs. tomorrow; `right` = correct vs. direction) via built-in Offline Smart WSD or optional Look-Ahead **Ollama Local / Cloud LLM** alignment cached on disk.
- **Urdu ↔ Hindi ↔ Roman Script Bridge:** Watch Hindi videos in Urdu Nastaliq, Urdu videos in Hindi Devanagari, or either in Roman script — seamlessly sharing spoken Hindustani comprehension.
- **0 ms Multilingual Look-Ahead AI Subtitles:** Bundled `ffmpeg-static` + Silero VAD + **Parakeet TDT 0.6B v2** (English) and **Whisper Large-v3-Turbo** (Urdu, Hindi, Arabic, Spanish, Italian, German).
- **Authentic Multi-Locale Pronunciation & SM-2 Spaced Repetition:** Native neural audio (`de-DE`, `es-ES`, `it-IT`, `en-US`, `ur-PK`, `hi-IN`, `ar-SA`) cached locally for 0 ms offline replay, per-language-pair SM-2 mastery tracking, and native `0.7x` slow-replay quizzes.
- **VLC-Pro Cinema Player:** Multi-track MKV audio & subtitle switching, 4K HEVC/VP9/AV1 passthrough, 200% audio boost + 5-band Equalizer, MKV chapters, Season Playlist + Resume Memory, HLS/RTSP network streams, and PNG snapshots.

---

## Repository Structure

```text
DeutschStream/
├── desktop/     # LinguaStream Cross-Platform Electron Cinema Media Player (42 language pairs)
├── extension/   # Zero-build Manifest V3 Chrome Extension (load in chrome://extensions)
└── .github/     # Automated Windows / macOS / Linux GitHub Releases pipeline
```
