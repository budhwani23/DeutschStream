"use strict";

const path = require("path");
const fs = require("fs");
const { app, BrowserWindow, ipcMain, dialog, Menu } = require("electron");

const localStore = require("./store/localStore");
const { LocalSyncServer } = require("./syncServer");
const { AutoSubtitleExtractor } = require("./bridges/subtitleExtractor");
const { LocalMediaServer } = require("./player/mediaServer");
const { probeMediaInfo } = require("./player/ffmpegUtil");
const { loadCachedSrt, cuesToSrt } = require("./player/subtitleCache");
const { LookaheadTranscriber } = require("./player/lookaheadTranscriber");

const EXT_ROOT = path.resolve(__dirname, "..", "extension");

let mainWindow = null;
let syncServer = null;
let mediaServer = null;
let autoExtractor = null;
let lookahead = null;

function loadSharedJson(relPath) {
  try {
    return JSON.parse(fs.readFileSync(path.join(EXT_ROOT, relPath), "utf8"));
  } catch (err) {
    console.error(`[DeutschStream Player] Failed to load ${relPath}:`, err);
    return {};
  }
}

function createPlayerWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 880,
    minHeight: 540,
    title: "DeutschStream Player — Zero-Latency German Immersion",
    backgroundColor: "#090d16",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, "player", "player.html"));

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function getInitialVideoPath() {
  const cliVideo =
    process.env.DEUTSCHSTREAM_OPEN_VIDEO ||
    process.argv.find((a) => /\.(mp4|mkv|webm|mov|avi|m4v)$/i.test(a) && fs.existsSync(a));
  return cliVideo && fs.existsSync(cliVideo) ? path.resolve(cliVideo) : "";
}

async function openVideoFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, error: "Selected video file does not exist." };
  }

  if (lookahead) lookahead.cancelJob();

  const info = await probeMediaInfo(filePath);
  const media = mediaServer.registerMedia(filePath, info);

  // Tier 1: Instant existing subtitles (sibling .srt/.vtt, embedded MKV/MP4 via ffmpeg-static, or cached ASR .srt)
  let subtitle = null;
  try {
    subtitle = (await autoExtractor.resolveForMedia(filePath)) || loadCachedSrt(filePath);
  } catch (_) {
    subtitle = loadCachedSrt(filePath);
  }

  return {
    ok: true,
    filePath,
    fileName: path.basename(filePath),
    info,
    streamUrl: info.needsRemux ? `${media.remuxBaseUrl}?start=0` : media.directUrl,
    remuxBaseUrl: media.remuxBaseUrl,
    needsRemux: Boolean(info.needsRemux),
    subtitle: subtitle || null,
  };
}

function setupIpc() {
  ipcMain.handle("ds:load-init", () => {
    return {
      settings: localStore.getSettings(),
      vocab: localStore.getVocab(),
      dictionary: loadSharedJson("data/de_freq_1000.json"),
      lemmaMap: loadSharedJson("data/lemma_map.json"),
      storeDir: localStore.STORE_DIR,
      initialVideoPath: getInitialVideoPath(),
    };
  });

  ipcMain.handle("ds:save-settings", (_evt, patch) => {
    return localStore.saveSettings(patch);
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

  ipcMain.handle("ds:pick-video", async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Open Local Video File",
      filters: [
        { name: "Video Files", extensions: ["mp4", "mkv", "webm", "mov", "avi", "m4v", "ts"] },
        { name: "All Files", extensions: ["*"] },
      ],
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) return null;
    return openVideoFile(res.filePaths[0]);
  });

  ipcMain.handle("ds:open-video-path", async (_evt, filePath) => {
    return openVideoFile(filePath);
  });

  ipcMain.handle("ds:pick-subtitle", async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Load English Subtitle File (.srt / .vtt)",
      filters: [
        { name: "Subtitle Files", extensions: ["srt", "vtt"] },
        { name: "All Files", extensions: ["*"] },
      ],
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) return null;
    const filePath = res.filePaths[0];
    return {
      source: "direct",
      filePath,
      fileName: path.basename(filePath),
      content: fs.readFileSync(filePath, "utf8"),
    };
  });

  ipcMain.handle("ds:export-srt", async (_evt, payload) => {
    if (!mainWindow || !payload || !Array.isArray(payload.cues) || payload.cues.length === 0) {
      return { ok: false, error: "No subtitles available to export." };
    }
    const base = String(payload.defaultName || "subtitles").replace(/\.[^.]+$/, "");
    const res = await dialog.showSaveDialog(mainWindow, {
      title: "Export Generated Subtitles (.srt)",
      defaultPath: `${base}.en.srt`,
      filters: [{ name: "SubRip Subtitle", extensions: ["srt"] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(res.filePath, cuesToSrt(payload.cues), "utf8");
    return { ok: true, filePath: res.filePath };
  });

  ipcMain.handle("ds:start-lookahead", async (_evt, payload) => {
    if (!lookahead || !payload || !payload.filePath) {
      return { ok: false, error: "No active video file" };
    }
    const settings = localStore.getSettings();
    return lookahead.startForFile(payload.filePath, payload.duration, {
      startAtSec: payload.startAtSec || 0,
      device: settings.asrDevice || "cpu",
    });
  });

  ipcMain.on("ds:lookahead-seek", (_evt, seconds) => {
    if (lookahead) {
      lookahead.notifySeek(seconds);
    }
  });

  ipcMain.handle("ds:toggle-fullscreen", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const next = !mainWindow.isFullScreen();
    mainWindow.setFullScreen(next);
    return next;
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

  autoExtractor = new AutoSubtitleExtractor();
  mediaServer = new LocalMediaServer();
  await mediaServer.start();

  lookahead = new LookaheadTranscriber({
    onProgress: (info) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ds:lookahead-progress", info);
      }
    },
    onCues: (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ds:lookahead-cues", payload);
      }
    },
    onError: (message) => {
      console.error("[DeutschStream Look-Ahead ASR]", message);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ds:lookahead-progress", {
          status: "error",
          message: `ASR error: ${message}`,
        });
      }
    },
  });

  syncServer = new LocalSyncServer({
    onVocabSynced: (merged, meta) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("ds:vocab-updated", merged);
        mainWindow.webContents.send("ds:sync-status", meta);
      }
    },
  });
  await syncServer.start();

  setupIpc();
  createPlayerWindow();
  setupExternalVocabWatcher();
});

app.on("will-quit", () => {
  if (lookahead) lookahead.stop();
  if (mediaServer) mediaServer.stop();
  if (syncServer) syncServer.stop();
  fs.unwatchFile(localStore.VOCAB_FILE);
});

app.on("window-all-closed", () => {
  app.quit();
});
