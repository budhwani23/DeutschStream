# DeutschStream Desktop HUD (Cross-Platform)

A transparent, always-on-top, click-through Electron HUD that brings **DeutschStream** (progressive German immersion, hover tooltips with `🔊` pronunciation & English phonetic guides, periodic quizzes with `0.7x` slow replay, end-of-video word summaries, and Chrome SM-2 vocab sync) to **any local desktop media player** on **Windows, macOS, and Linux**.

## 1. Install & Launch the Desktop HUD

```bash
cd desktop
npm install
npm start
```

> The HUD starts completely click-through over your screen — clicks pass straight through to VLC, mpv, IINA, PotPlayer, or QuickTime except when hovering over German subtitle words, tooltips, the top control pill, or an open quiz/summary modal.

### Keyboard Shortcuts
- **`Ctrl+Shift+D`** (macOS: **`Cmd+Shift+D`**) — Show / hide top control bar
- **`Ctrl+Shift+S`** (macOS: **`Cmd+Shift+S`**) — Open Video Word Summary modal
- **`Ctrl+Shift+P`** (macOS: **`Cmd+Shift+P`**) — Play / Pause Manual Sync clock

---

## 2. Connect Your Local Media Player

### Option A — VLC Media Player (Auto-Sync + Auto Subtitles + `0.7x` Slow Replay)
1. In VLC, open **Tools → Preferences** → select **All** (bottom-left) → **Interface → Main interfaces** → check **Web**.
2. Under **Main interfaces → Lua**, set **Lua HTTP Password** to `deutschstream` (or set your own password in the HUD `⚙` menu).
3. Restart VLC and play your movie. DeutschStream automatically checks the same folder for a matching `.en.srt`/`.srt`/`.vtt` file — and if none exists, extracts the embedded English subtitle track from `.mkv`/`.mp4` using `ffmpeg` (if `ffmpeg` is on your PATH). You can also click **Load Sub/Video** and pick a `.mkv`/`.mp4` directly.

### Option B — mpv / IINA (Auto-Sync + Live Embedded MKV Subs + `0.7x` Slow Replay)
Launch `mpv` with its JSON IPC socket enabled:
- **macOS / Linux:**
  ```bash
  mpv --input-ipc-server=/tmp/mpvsocket --sub-visibility=no movie.mkv
  ```
- **Windows (PowerShell):**
  ```powershell
  mpv --input-ipc-server=\\.\pipe\mpvsocket --sub-visibility=no movie.mkv
  ```
> `mpv` exposes live `sub-text` over IPC **and** its file path for automatic sibling/embedded subtitle loading — zero manual `.srt` selection needed!

### Option C — 🎙 Live Audio Mode (Moonshine HD + Silero VAD, Works on *ANY* Player & *ANY* OS — Zero Subtitle Files!)
Works with **PotPlayer, QuickTime, Windows Media Player, VLC, Netflix desktop app, Kodi, Plex, Zoom, Discord, or videos with no subtitles at all**:
1. Run `npm install` in `desktop/` (installs lightweight `sherpa-onnx-node` prebuilt binaries — no compiler needed).
2. Click **`🎙 Live Audio`** in the top HUD bar.
3. On first click, DeutschStream downloads **Moonshine Base HD int8 + Silero VAD** (~274 MB, cached in `~/.deutschstream/models/moonshine-base-en-int8/`).
4. Runs inside an isolated background worker thread capped at 1 CPU thread (~10x faster than real time, <10% CPU, never freezes your PC!), with native OS sample-rate C++ resampling, WebRTC DSP bypass, gentle Auto Gain Control for quiet videos, and zero-flicker streaming word locking!

### Option D — Universal Manual Sync (`.srt` / `.vtt` / `.mkv` File Picker)
1. Switch mode to **Manual** in the HUD bar.
2. Click **Load Sub/Video** to load a `.srt`/`.vtt` file (or extract embedded subs from a `.mkv`/`.mp4`).
3. Hit **`▶`** (or `Ctrl+Shift+P`) as your player starts, and fine-tune alignment anytime with **`-0.5s` / `+0.5s`**.

---

## 3. Sync Vocabulary With the Chrome Extension

### Zero-Setup Instant Sync (Recommended)
While the Electron Desktop HUD is running, it exposes a localhost-only sync endpoint (`127.0.0.1:47892`):
- Click **`↻ Sync Desktop`** in the Chrome extension popup (or **`↻ Sync`** in the Electron HUD bar) to merge vocabulary both ways immediately — no installer required!
- Opening the Chrome popup or answering quizzes also auto-syncs quietly in the background.

### Optional: Native Messaging Host (Sync Even When Desktop App Is Closed)
Install the Chrome Native Messaging host (`com.deutschstream.host`) if you want Chrome to keep syncing with `~/.deutschstream/vocab.json` even while the Electron app is closed:

1. Open `chrome://extensions`, enable **Developer mode**, and copy **DeutschStream**'s Extension ID.
2. Run the installer for your OS:
   - **Windows (PowerShell):**
     ```powershell
     .\native-host\install-windows.ps1 -ExtensionId <YOUR_EXTENSION_ID>
     ```
   - **macOS:**
     ```bash
     bash native-host/install-macos.sh <YOUR_EXTENSION_ID>
     ```
   - **Linux:**
     ```bash
     bash native-host/install-linux.sh <YOUR_EXTENSION_ID>
     ```
3. Reload **DeutschStream** in `chrome://extensions`. Your SM-2 Daily Lesson and known words now stay in sync across both Chrome and desktop players!
