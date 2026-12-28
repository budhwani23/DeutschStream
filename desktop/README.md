# DeutschStream Desktop HUD (Cross-Platform)

A transparent, always-on-top, click-through Electron HUD that brings **DeutschStream** (progressive German immersion, hover tooltips with `🔊` pronunciation & English phonetic guides, periodic quizzes with `0.7x` slow replay, end-of-video word summaries, and Chrome SM-2 vocab sync) to **any local desktop media player** on **Windows, macOS, and Linux**.

## 1. Install & Launch the Desktop HUD

```bash
cd desktop
npm install
npm start
```

### Enable NVIDIA RTX GPU Acceleration on Windows (Zero-Installer — Recommended for RTX 4050/30xx/40xx)
By default, `sherpa-onnx-node` ships CPU-only Windows DLLs. Run this once inside `desktop/` to automatically install the exact ABI-matched `sherpa-onnx` CUDA 12.x DLLs **plus** the official NVIDIA CUDA 12 + cuDNN 9 runtime DLLs directly from NVIDIA's PyPI wheels (no 3 GB CUDA Toolkit installer or Windows PATH edits needed):

```bash
npm run setup-gpu
```
*(You can revert to default CPU DLLs anytime with `npm run restore-cpu`, or jump between **GPU** and **CPU** live in the HUD bar dropdown!)*

> The HUD starts completely click-through over your screen — clicks pass straight through to VLC, mpv, Kodi, Windows Media Player, PotPlayer, or QuickTime except when hovering over German subtitle words, tooltips, the top control pill, or an open quiz/summary modal.

### Keyboard Shortcuts
- **`Ctrl+Shift+D`** (macOS: **`Cmd+Shift+D`**) — Show / hide top control bar
- **`Ctrl+Shift+S`** (macOS: **`Cmd+Shift+S`**) — Open Video Word Summary modal
- **`Ctrl+Shift+P`** (macOS: **`Cmd+Shift+P`**) — Play / Pause Manual Sync clock

---

## 2. Connect Your Local Media Player

### Option A — 🎙 Live Audio Mode (Works on *ANY* Player & *ANY* OS — WMP, Kodi, YouTube, Games, Calls)
Click **`🎙 Live`** and use the dropdown right next to it to jump instantly between **GPU**, **CPU**, **Two-Pass Hybrid**, and **Cloud** transcription:

| Preset | Engine | Device | Best For |
|---|---|---|---|
| **`Parakeet (GPU)`** | NVIDIA Parakeet TDT 0.6B v2 + Silero VAD | RTX CUDA GPU (auto-fallback CPU) | Highest offline accuracy (~2–3% WER), native punctuation, ~50ms GPU decode |
| **`Parakeet (CPU)`** | NVIDIA Parakeet TDT 0.6B v2 + Silero VAD | CPU (forced) | Highest offline accuracy on CPU-only systems |
| **`Hybrid (GPU)`** | **Two-Pass:** Zipformer Live Preview → Parakeet Finalizer | GPU + CPU | Instant ~200ms word-by-word preview that snaps to punctuated Parakeet accuracy on pause |
| **`Hybrid (CPU)`** | **Two-Pass:** Zipformer Live Preview → Parakeet Finalizer | CPU | Two-pass preview + high-accuracy finalizer without a GPU |
| **`Zipformer (CPU)`** | Zipformer HD (Beam 8 + Hotwords + English Punctuation) | CPU (1 thread) | Ultra-lightweight streaming (~69 MB, <6% CPU) |
| **`Deepgram Cloud`** | Deepgram Nova-3 / Nova-2 WebSocket (BYOK) | Cloud (~0% PC load) | Maximum movie/music accuracy with zero local CPU/GPU load (add your API key in `⚙`) |

**Audio & Decoder Pipeline Highlights:**
- Off-main-thread **`AudioWorklet`** capture with WebRTC voice-call DSP disabled (`echoCancellation/noiseSuppression/autoGainControl: false`), 80 Hz rumble filter, stereo-to-mono downmix, and smart peak-limited dialogue leveling.
- Configurable **Beam Width (`4` / `8` / `12`)**, **Custom Hotwords / Character Names**, and **English Punctuation Restoration** inside Settings (`⚙`).

### Option B — 1-Click Online Subtitle Fetch (100% Accuracy, 0% CPU for Movies & Shows)
Click **`Fetch Sub`** in the top HUD bar to search & download exact human-written English `.srt` files via OpenSubtitles (add your free API key in `⚙`) directly into DeutschStream — ideal for Windows Media Player, Kodi, and VLC movies.

### Option C — Kodi (Auto-Sync + File Auto-Subtitle Discovery)
1. In Kodi, enable **Settings → Services → Control → Allow remote control via HTTP** (default port `8081` in DeutschStream `⚙`, or match Kodi's port).
2. Switch mode to **Auto** or **Kodi**. DeutschStream syncs timestamps and automatically checks for sibling `.srt`/`.vtt` or embedded `.mkv` subtitles.

### Option D — VLC Media Player (Auto-Sync + Auto Subtitles + `0.7x` Slow Replay)
1. In VLC, open **Tools → Preferences** → select **All** (bottom-left) → **Interface → Main interfaces** → check **Web**.
2. Under **Main interfaces → Lua**, set **Lua HTTP Password** to `deutschstream` (or configure in `⚙`).
3. Restart VLC and play your movie. DeutschStream automatically checks for sibling `.en.srt`/`.srt`/`.vtt` files or extracts embedded subtitles via `ffmpeg`.

### Option E — mpv / IINA (Auto-Sync + Live Embedded MKV Subs + `0.7x` Slow Replay)
```bash
# macOS / Linux
mpv --input-ipc-server=/tmp/mpvsocket --sub-visibility=no movie.mkv
# Windows PowerShell
mpv --input-ipc-server=\\.\pipe\mpvsocket --sub-visibility=no movie.mkv
```

### Option F — Universal Manual Sync (`.srt` / `.vtt` / `.mkv` File Picker)
1. Switch mode to **Manual**, click **Load Sub/Video** (or **Fetch Sub**), hit **`▶`** (`Ctrl+Shift+P`), and fine-tune with **`-0.5s` / `+0.5s`**.

---

## 3. Sync Vocabulary With the Chrome Extension

### Zero-Setup Instant Sync (Recommended)
While the Electron Desktop HUD is running, it exposes a localhost-only sync endpoint (`127.0.0.1:47892`):
- Click **`↻ Sync Desktop`** in the Chrome extension popup (or **`↻ Sync`** in the Electron HUD bar) to merge vocabulary both ways immediately — no installer required!

### Optional: Native Messaging Host (Sync Even When Desktop App Is Closed)
Install `com.deutschstream.host` via `desktop/native-host/install-windows.ps1`, `install-macos.sh`, or `install-linux.sh` using your Chrome Extension ID.
