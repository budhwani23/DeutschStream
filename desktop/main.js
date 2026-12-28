"use strict";

const path = require("path");
const fs = require("fs");
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  screen,
  globalShortcut,
  Tray,
  Menu,
  nativeImage,
  session,
  desktopCapturer,
  clipboard,
} = require("electron");

const localStore = require("./store/localStore");
const { SyncManager } = require("./bridges/syncManager");
const { LocalSyncServer } = require("./syncServer");
const { AutoSubtitleExtractor } = require("./bridges/subtitleExtractor");
const { StreamingAsrEngine } = require("./bridges/streamingAsrEngine");
const { DeepgramAsrEngine } = require("./bridges/deepgramEngine");
const { OnlineSubtitleFetcher } = require("./bridges/onlineSubtitleFetcher");

const EXT_ROOT = path.resolve(__dirname, "..", "extension");

// Prepend sherpa-onnx-win-x64 to PATH on Windows so bundled CUDA 12 / cuDNN 9 DLLs
// are always discoverable by onnxruntime_providers_cuda.dll without System PATH edits
if (process.platform === "win32") {
  try {
    const winPkgDir = path.dirname(require.resolve("sherpa-onnx-win-x64/package.json"));
    const curPath = process.env.PATH || process.env.Path || "";
    if (!curPath.toLowerCase().includes(winPkgDir.toLowerCase())) {
      process.env.PATH = `${winPkgDir};${curPath}`;
    }
  } catch (_) {}
}

let mainWindow = null;
let tray = null;
let syncManager = null;
let syncServer = null;
let autoExtractor = null;
let onlineSubFetcher = null;
let asrEngine = null;
let deepgramEngine = null;
let activeAsrBackend = null;
let lastAutoMediaPath = "";
let isInteractive = false;
let clickThroughLeaveTimer = null;

function resolveAsrPreset(settings, override) {
  const merged = { ...(settings || {}), ...(override || {}) };
  const preset = String(merged.asrPreset || "parakeet-gpu");
  if (preset === "deepgram-cloud") {
    return {
      backend: "deepgram",
      deepgramApiKey: merged.deepgramApiKey || "",
      deepgramModel: merged.deepgramModel || "nova-2",
      deepgramRegion: merged.deepgramRegion || "auto",
      hotwords: merged.asrHotwords || "",
    };
  }
  const map = {
    "parakeet-gpu": { asrMode: "parakeet", asrDevice: "gpu" },
    "parakeet-cpu": { asrMode: "parakeet", asrDevice: "cpu" },
    "hybrid-gpu": { asrMode: "hybrid", asrDevice: "gpu" },
    "hybrid-cpu": { asrMode: "hybrid", asrDevice: "cpu" },
    "zipformer-cpu": { asrMode: "zipformer", asrDevice: "cpu" },
  };
  const chosen = map[preset] || map["parakeet-gpu"];
  return {
    backend: "local",
    asrMode: chosen.asrMode,
    asrDevice: chosen.asrDevice,
    beamWidth: Number(merged.asrBeamWidth) || 8,
    hotwords: merged.asrHotwords || "",
    enablePunctuation: merged.asrEnablePunctuation !== false,
  };
}

function loadSharedJson(relPath) {
  try {
    return JSON.parse(fs.readFileSync(path.join(EXT_ROOT, relPath), "utf8"));
  } catch (err) {
    console.error(`[DeutschStream Desktop] Failed to load ${relPath}:`, err);
    return {};
  }
}

function setClickThrough(interactive) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const next = Boolean(interactive);

  if (next) {
    if (clickThroughLeaveTimer) {
      clearTimeout(clickThroughLeaveTimer);
      clickThroughLeaveTimer = null;
    }
    if (!isInteractive) {
      isInteractive = true;
      mainWindow.setIgnoreMouseEvents(false);
    }
  } else {
    // Small debounce prevents rapid WS_EX_TRANSPARENT toggling on Windows DWM
    if (clickThroughLeaveTimer) return;
    clickThroughLeaveTimer = setTimeout(() => {
      clickThroughLeaveTimer = null;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (isInteractive) {
        isInteractive = false;
        mainWindow.setIgnoreMouseEvents(true, { forward: true });
      }
    }, 80);
  }
}

function createHudWindow() {
  const display = screen.getPrimaryDisplay();
  const bounds = display.bounds;

  // On Windows, matching exact display height on a transparent frameless window can
  // trigger DWM fullscreen chrome/titlebar glitches; 1px shorter avoids it cleanly.
  const safeHeight =
    process.platform === "win32" ? Math.max(200, bounds.height - 1) : bounds.height;

  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: safeHeight,
    title: "",
    show: false,
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    backgroundMaterial: "none",
    roundedCorners: false,
    autoHideMenuBar: true,
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    skipTaskbar: process.platform === "win32",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Ensure native menu bar is completely removed on Windows/Linux
  mainWindow.removeMenu();
  mainWindow.setMenuBarVisibility(false);
  mainWindow.setIgnoreMouseEvents(true, { forward: true });

  mainWindow.once("ready-to-show", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    // showInactive avoids initial white HWND frame flash & focus-stealing on Windows
    mainWindow.showInactive();
    // Stay above fullscreen desktop media players on macOS & Windows
    try {
      mainWindow.setAlwaysOnTop(true, "screen-saver", 1);
      mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch (_) {}
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "hud.html"));

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function createTray() {
  try {
    const iconPath = path.join(EXT_ROOT, "icons", "icon48.png");
    const icon = nativeImage.createFromPath(iconPath);
    tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
    tray.setToolTip("DeutschStream Desktop HUD");

    const menu = Menu.buildFromTemplate([
      {
        label: "Toggle Control Bar (Ctrl/Cmd+Shift+D)",
        click: () => {
          if (mainWindow) mainWindow.webContents.send("ds:toggle-bar");
        },
      },
      {
        label: "Load .SRT / .VTT Subtitles...",
        click: async () => {
          const picked = await pickSubtitleFile();
          if (picked && mainWindow) {
            mainWindow.webContents.send("ds:subtitle-loaded", picked);
          }
        },
      },
      {
        label: "Sync Vocabulary with Chrome",
        click: () => {
          if (syncServer) {
            const res = syncServer.triggerDesktopSync();
            if (mainWindow) {
              mainWindow.webContents.send("ds:vocab-updated", res.vocab);
              mainWindow.webContents.send("ds:sync-status", {
                syncedAt: res.syncedAt,
                wordCount: res.wordCount,
                source: "desktop",
              });
            }
          }
        },
      },
      {
        label: "Open Video Word Summary (Ctrl/Cmd+Shift+S)",
        click: () => {
          if (mainWindow) mainWindow.webContents.send("ds:open-summary");
        },
      },
      { type: "separator" },
      {
        label: "Quit DeutschStream HUD",
        click: () => app.quit(),
      },
    ]);
    tray.setContextMenu(menu);
  } catch (err) {
    console.warn("[DeutschStream Desktop] Tray unavailable:", err.message);
  }
}

async function pickSubtitleFile() {
  if (!mainWindow) return null;
  setClickThrough(true);
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Select Subtitle (.srt/.vtt) or Video File (.mkv/.mp4)",
    filters: [
      { name: "Subtitles & Videos", extensions: ["srt", "vtt", "mkv", "mp4", "mov", "avi", "m4v", "webm"] },
      { name: "Subtitles Only", extensions: ["srt", "vtt"] },
      { name: "All Files", extensions: ["*"] },
    ],
    properties: ["openFile"],
  });
  setClickThrough(false);

  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return null;
  }
  const filePath = result.filePaths[0];
  try {
    if (autoExtractor) {
      const resolved = await autoExtractor.resolveForMedia(filePath);
      if (resolved) return resolved;
    }
    const ext = path.extname(filePath).toLowerCase();
    if (ext === ".srt" || ext === ".vtt") {
      return {
        source: "direct",
        filePath,
        fileName: path.basename(filePath),
        content: fs.readFileSync(filePath, "utf8"),
      };
    }
    return { error: "No sibling .srt/.vtt or embedded subtitle track found (install ffmpeg for .mkv extraction)." };
  } catch (err) {
    console.error("[DeutschStream Desktop] Failed reading subtitle/media file:", err);
    return null;
  }
}

function setupIpc() {
  ipcMain.handle("ds:load-init", () => {
    return {
      settings: localStore.getSettings(),
      vocab: localStore.getVocab(),
      dictionary: loadSharedJson("data/de_freq_1000.json"),
      lemmaMap: loadSharedJson("data/lemma_map.json"),
      storeDir: localStore.STORE_DIR,
    };
  });

  ipcMain.handle("ds:save-settings", (_evt, patch) => {
    const next = localStore.saveSettings(patch);
    if (syncManager) {
      syncManager.updateSettings(next);
    }
    return next;
  });

  ipcMain.handle("ds:save-vocab", (_evt, vocab) => {
    const merged = localStore.mergeAndSaveVocab(vocab);
    if (syncServer) {
      syncServer.notifyClients("sync_requested", {
        syncedAt: Date.now(),
        wordCount: Object.keys(merged).length,
      });
    }
    return merged;
  });

  ipcMain.handle("ds:get-vocab", () => {
    return localStore.getVocab();
  });

  ipcMain.handle("ds:sync-now", () => {
    if (syncServer) {
      return syncServer.triggerDesktopSync();
    }
    const vocab = localStore.getVocab();
    return { ok: true, vocab, wordCount: Object.keys(vocab).length, syncedAt: Date.now() };
  });

  ipcMain.handle("ds:pick-subtitle", () => {
    return pickSubtitleFile();
  });

  ipcMain.handle("ds:search-online-sub", async (_evt, query) => {
    if (!onlineSubFetcher) return { ok: false, error: "Subtitle fetcher unavailable", results: [] };
    const s = localStore.getSettings();
    try {
      return await onlineSubFetcher.search(query, s.openSubtitlesApiKey);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err), results: [] };
    }
  });

  ipcMain.handle("ds:download-online-sub", async (_evt, payload) => {
    if (!onlineSubFetcher || !payload) return { ok: false, error: "Invalid subtitle request" };
    const s = localStore.getSettings();
    try {
      return await onlineSubFetcher.download(payload.fileId, payload.fileName, s.openSubtitlesApiKey);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle("ds:asr-start", async (_evt, override) => {
    const cfg = resolveAsrPreset(localStore.getSettings(), override);

    // Stop the inactive backend before starting the selected one
    if (cfg.backend === "deepgram") {
      if (asrEngine) asrEngine.stop();
      if (!deepgramEngine) return { ok: false, error: "Deepgram engine not initialized" };
      activeAsrBackend = deepgramEngine;
      const res = await deepgramEngine.ensureStarted(cfg);
      if (res && res.ok && syncManager) {
        syncManager.setPaused(true);
      }
      return res;
    }

    if (deepgramEngine) deepgramEngine.stop();
    if (!asrEngine) return { ok: false, error: "Local ASR engine not initialized" };
    activeAsrBackend = asrEngine;
    const res = await asrEngine.ensureStarted(cfg);
    if (res && res.ok && syncManager) {
      syncManager.setPaused(true);
    }
    return res;
  });

  ipcMain.on("ds:asr-frame", (_evt, payload) => {
    if (!activeAsrBackend || !payload) return;
    if (payload.samples) {
      activeAsrBackend.pushAudioFrame(payload.samples, payload.sampleRate);
    } else {
      activeAsrBackend.pushAudioFrame(payload, 16000);
    }
  });

  ipcMain.on("ds:asr-stop", () => {
    if (asrEngine) asrEngine.stop();
    if (deepgramEngine) deepgramEngine.stop();
    activeAsrBackend = null;
    if (syncManager) {
      syncManager.setPaused(false);
    }
  });

  ipcMain.on("ds:set-interactive", (_evt, interactive) => {
    setClickThrough(interactive);
  });

  ipcMain.on("ds:focus-window", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      setClickThrough(true);
      try {
        mainWindow.focus();
      } catch (_) {}
    }
  });

  ipcMain.handle("ds:read-clipboard", () => {
    try {
      return clipboard.readText() || "";
    } catch (_) {
      return "";
    }
  });

  ipcMain.handle("ds:player-command", async (_evt, payload) => {
    if (!syncManager || !payload) return { ok: false };
    const { action, value } = payload;
    switch (action) {
      case "pause":
        await syncManager.pause();
        return { ok: true };
      case "play":
        await syncManager.play();
        return { ok: true };
      case "seek":
        await syncManager.seek(value);
        return { ok: true };
      case "rate":
        await syncManager.setPlaybackRate(value);
        return { ok: true };
      case "manual-nudge":
        return { ok: true, offset: syncManager.manual.nudgeOffset(value) };
      case "manual-duration":
        syncManager.manual.setDuration(value);
        return { ok: true };
      case "manual-filename":
        syncManager.manual.setFilename(value);
        return { ok: true };
      default:
        return { ok: false };
    }
  });

  ipcMain.on("ds:quit", () => {
    app.quit();
  });
}

function setupExternalVocabWatcher() {
  localStore.getSettings();
  fs.watchFile(localStore.VOCAB_FILE, { interval: 2000 }, () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("ds:vocab-updated", localStore.getVocab());
    }
  });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);

  // Enable cross-platform system loopback audio capture for Live Audio Whisper mode
  try {
    session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ["screen"] });
        callback({ video: sources[0], audio: "loopback" });
      } catch (_) {
        callback({});
      }
    });
  } catch (err) {
    console.warn("[DeutschStream Desktop] DisplayMedia loopback setup warning:", err.message);
  }

  autoExtractor = new AutoSubtitleExtractor();
  onlineSubFetcher = new OnlineSubtitleFetcher();
  const asrCallbacks = {
    onProgress: (info) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ds:asr-progress", info);
      }
    },
    onTranscript: (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ds:asr-transcript", payload);
      }
    },
    onError: (message) => {
      console.error("[DeutschStream Live Audio Error]", message);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ds:asr-progress", {
          status: "error",
          message: `Live Audio error: ${message}`,
        });
      }
    },
  };
  asrEngine = new StreamingAsrEngine(asrCallbacks);
  deepgramEngine = new DeepgramAsrEngine(asrCallbacks);

  setupIpc();

  syncServer = new LocalSyncServer({
    onVocabSynced: (merged, meta) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ds:vocab-updated", merged);
        mainWindow.webContents.send("ds:sync-status", meta);
      }
    },
  });
  await syncServer.start();

  createHudWindow();
  createTray();
  setupExternalVocabWatcher();

  syncManager = new SyncManager(localStore.getSettings(), (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("ds:player-state", state);
    }

    // Option 1: Auto-discover sibling .srt/.vtt or extract embedded MKV subtitles via ffmpeg
    if (
      state &&
      state.connected &&
      state.filePath &&
      state.filePath !== lastAutoMediaPath &&
      autoExtractor
    ) {
      lastAutoMediaPath = state.filePath;
      autoExtractor
        .resolveForMedia(state.filePath)
        .then((sub) => {
          if (sub && sub.content && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("ds:subtitle-loaded", sub);
          }
        })
        .catch(() => {});
    }
  });
  syncManager.start();

  globalShortcut.register("CommandOrControl+Shift+D", () => {
    if (mainWindow) mainWindow.webContents.send("ds:toggle-bar");
  });
  globalShortcut.register("CommandOrControl+Shift+S", () => {
    if (mainWindow) mainWindow.webContents.send("ds:open-summary");
  });
  globalShortcut.register("CommandOrControl+Shift+P", () => {
    if (mainWindow) mainWindow.webContents.send("ds:toggle-manual-play");
  });
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (clickThroughLeaveTimer) clearTimeout(clickThroughLeaveTimer);
  if (asrEngine) asrEngine.stop();
  if (deepgramEngine) deepgramEngine.stop();
  if (syncManager) syncManager.stop();
  if (syncServer) syncServer.stop();
  fs.unwatchFile(localStore.VOCAB_FILE);
});

app.on("window-all-closed", () => {
  app.quit();
});
