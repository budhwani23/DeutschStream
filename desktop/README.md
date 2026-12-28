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

### Option A — VLC Media Player (Auto-Sync + `0.7x` Slow Replay)
1. In VLC, open **Tools → Preferences** → select **All** (bottom-left) → **Interface → Main interfaces** → check **Web**.
2. Under **Main interfaces → Lua**, set **Lua HTTP Password** to `deutschstream` (or set your own password in the HUD `⚙` menu).
3. Restart VLC and play your movie, then click **Load .SRT/.VTT** in the HUD. (Disable VLC's native subtitles with `V` so only DeutschStream's overlay displays.)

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
> Because `mpv` exposes live `sub-text` over IPC, DeutschStream can even translate embedded `.mkv` subtitle tracks automatically without loading a separate `.srt` file!

### Option C — Universal Manual Sync (Any Player: PotPlayer, QuickTime, Windows Media Player, Kodi, Plex)
1. Switch mode to **Manual Sync** in the HUD bar.
2. Click **Load .SRT/.VTT** to select the movie's English subtitle file.
3. Hit **`▶`** (or `Ctrl+Shift+P`) as your player starts, and fine-tune alignment anytime with **`Sub -0.5s` / `Sub +0.5s`**.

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
