# DeutschStream

Learn German naturally while watching any video — both in your browser (**Chrome Extension** for YouTube, Netflix, Coursera, Vimeo) and locally on your PC/Mac (**DeutschStream Desktop Media Player** for `.mkv`, `.mp4`, `.webm`, `.mov`, and HLS/RTSP streams).

---

## Download Desktop Media Player (Windows, macOS & Linux)

Pre-built installers with bundled `ffmpeg`, custom app icon, and 0 ms German immersion subtitles are published on the **[GitHub Releases](https://github.com/budhwani23/DeutschStream/releases/latest)** page:

| Platform | Recommended Download | Direct Page |
| :--- | :--- | :--- |
| **Windows (x64)** | `DeutschStream-Setup-*.exe` (Installer) or `DeutschStream-Portable-*.exe` | [Download for Windows](https://github.com/budhwani23/DeutschStream/releases/latest) |
| **macOS (Apple Silicon)** | `DeutschStream-*-mac-arm64.dmg` (M1 / M2 / M3 / M4) | [Download for macOS (arm64)](https://github.com/budhwani23/DeutschStream/releases/latest) |
| **macOS (Intel)** | `DeutschStream-*-mac-x64.dmg` | [Download for macOS (Intel)](https://github.com/budhwani23/DeutschStream/releases/latest) |
| **Linux (x64)** | `DeutschStream-*-linux-*.AppImage` or `.deb` (Ubuntu/Debian) | [Download for Linux](https://github.com/budhwani23/DeutschStream/releases/latest) |

> Browse all versions and changelogs at **[github.com/budhwani23/DeutschStream/releases](https://github.com/budhwani23/DeutschStream/releases)**.
> Want to run or build the desktop player from source? See **[desktop/README.md](desktop/README.md)**.

---

## Core Features

- **Progressive Immersion Slider (1%–100%):** Dynamically replaces English subtitle words with German equivalents prioritized by frequency and part of speech.
- **Lemma-Based Vocabulary Tracker (SM-2):** Tracks words by base German lemma (`new` → `learning` → `known` → `mastered`). Known and mastered words stay in German permanently regardless of the slider.
- **Authentic German (`de-DE`) Pronunciation & Tooltips:** Hover any German word for `der/die/das` article, English translation, phonetic guide, and native Hochdeutsch audio playback (cached locally for 0 ms offline replay).
- **Periodic In-Video Quizzes (5 / 10 / 30 min):** Pauses playback after the active cue to quiz a recent German word. Wrong answers automatically rewind and replay the line at `0.7x` speed and schedule next-day SM-2 review.
- **VLC-Pro Desktop Media Player:** Full-bleed cinema UI with multi-track MKV audio & subtitle switching, 4K HEVC/VP9/AV1 passthrough, 200% audio boost + 5-band EQ, MKV chapters, Season Playlist + Resume Memory, HLS/RTSP network streams, and **0 ms Look-Ahead AI Subtitles** (Silero VAD + Parakeet TDT 0.6B v2).
- **Two-Way Chrome ↔ Desktop Sync:** Vocabulary learned in the Desktop Player syncs cleanly with the Chrome Extension's daily SM-2 lesson dashboard.

---

## Repository Structure

```text
DeutschStream/
├── extension/   # Zero-build Manifest V3 Chrome Extension (load in chrome://extensions)
├── desktop/     # Cross-platform Electron VLC-Pro Zero-Latency Desktop Media Player
└── .github/     # Automated Windows / macOS / Linux GitHub Releases pipeline
```

---

## Install Chrome Extension (Load Unpacked)

1. Clone this repository:
   ```bash
   git clone https://github.com/budhwani23/DeutschStream.git
   ```
2. Open `chrome://extensions` in Google Chrome and enable **Developer mode**.
3. Click **Load unpacked** and select the **`DeutschStream/extension`** folder.
4. Open any video with English captions (YouTube, Netflix, Coursera, Vimeo, or HTML5 `<video>`) and adjust your immersion level from the extension popup.
