# LinguaStream — Universal Zero-Latency Desktop Media Player

A standalone, cross-platform cinema media player combining **VLC-grade playback controls** with **true `0 ms` latency multi-language immersion subtitles across 42 language pairs** (`EN`, `DE`, `ES`, `IT`, `UR`, `HI`, `AR`) — powered by bundled **`ffmpeg-static`**, **Silero VAD**, **Parakeet TDT 0.6B v2** (English) + **Whisper Large-v3-Turbo** (multilingual), a **Universal Concept Hub**, **Context-Aware WSD**, and **Urdu ↔ Hindi ↔ Roman** script bridging.

## Download Pre-Built Installers (Windows, macOS & Linux)

Download ready-to-run installers from **[GitHub Releases](https://github.com/budhwani23/DeutschStream/releases/latest)**:

- **Windows (x64):** `LinguaStream-Setup-*.exe` (NSIS Installer) or `LinguaStream-Portable-*.exe`
- **macOS (Apple Silicon & Intel):** `LinguaStream-*-mac-arm64.dmg` (M1–M4) / `LinguaStream-*-mac-x64.dmg` (Intel)
- **Linux (x64):** `LinguaStream-*-linux-*.AppImage` or `LinguaStream-*-linux-*.deb`

---

## Run, Test & Build From Source

```bash
cd desktop
npm install
npm start
```

### Run Full Automated Test Suite (Includes 42-Pair Matrix & Live Electron E2E)
```bash
npm test          # Fast backend, 42-pair matrix, WSD, TTS & FFmpeg suite (~3s)
npm run test:e2e  # Live Electron E2E suite
npm run test:all  # Complete test suite
```

### Build Local Platform Installer
```bash
npm run dist:win    # Windows Setup .exe + Portable .exe
npm run dist:mac    # macOS .dmg + .zip
npm run dist:linux  # Linux .AppImage + .deb
```

### Compile Custom 5,000-Word Kaikki/Wiktionary Packs
```bash
node tools/build-lang-pack.js --kaikki ./kaikki-English.jsonl --source en --target es --out ~/.linguastream/packs/en-es.json
```

## Keyboard Shortcuts
- **`Ctrl+O`** — Open Video(s)
- **`Ctrl+U`** — Open Network Stream URL
- **`Space`** — Play / Pause (keeps current subtitle visible)
- **`←` / `→`** — Seek `-5s` / `+5s`
- **`Shift+←` / `Shift+→`** — Previous / Next MKV Chapter
- **`↑` / `↓`** — Volume Down / Up (up to `200%` boost)
- **`F`** (or double-click video) — Fullscreen
- **`Esc`** — Close open popovers / playlist
