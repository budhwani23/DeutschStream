"use strict";

const path = require("path");
const fs = require("fs");
const { app, BrowserWindow, ipcMain, dialog, Menu, nativeImage } = require("electron");

const localStore = require("./store/localStore");
const { LocalSyncServer } = require("./syncServer");
const { AutoSubtitleExtractor } = require("./bridges/subtitleExtractor");
const { LocalMediaServer } = require("./player/mediaServer");
const { probeMediaInfo, extractSubtitleTrackByIndex } = require("./player/ffmpegUtil");
const { loadCachedSrt, cuesToSrt } = require("./player/subtitleCache");
const { LookaheadTranscriber } = require("./player/lookaheadTranscriber");
const {
  getResumeEntry,
  saveResumePosition,
  scanSiblingVideos,
  getRecentFiles,
} = require("./player/playbackHistory");
const { getTtsAudio } = require("./engine/ttsEngine");
const { getPairId, getPairMeta } = require("./engine/languageRegistry");
const { loadLanguagePack } = require("./engine/packLoader");
const { alignCueBatch } = require("./engine/contextAligner");

const EXT_ROOT = app.isPackaged
  ? path.join(process.resourcesPath, "extension")
  : path.resolve(__dirname, "..", "extension");

function resolveAppIconPath() {
  const preferred =
    process.platform === "win32"
      ? path.join(__dirname, "build", "icon.ico")
      : path.join(__dirname, "build", "icon.png");
  if (fs.existsSync(preferred)) return preferred;
  const fallback = path.join(__dirname, "build", "icon.png");
  return fs.existsSync(fallback) ? fallback : undefined;
}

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

function getInitialVideoPath() {
  const cliVideo =
    process.env.DEUTSCHSTREAM_OPEN_VIDEO ||
    process.argv.find((a) => /\.(mp4|mkv|webm|mov|avi|m4v)$/i.test(a) && fs.existsSync(a));
  return cliVideo && fs.existsSync(cliVideo) ? path.resolve(cliVideo) : "";
}

function createPlayerWindow() {
  const iconPath = resolveAppIconPath();
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 820,
    minWidth: 920,
    minHeight: 560,
    title: "DeutschStream",
    icon: iconPath,
    backgroundColor: "#0a0a0c",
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

async function openVideoFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, error: "Selected video file does not exist." };
  }

  if (lookahead) lookahead.cancelJob();

  const info = await probeMediaInfo(filePath);
  const media = mediaServer.registerMedia(filePath, info);
  const resume = getResumeEntry(filePath);
  const siblings = scanSiblingVideos(filePath);

  // Tier 1: Instant existing subtitles (sibling .srt/.vtt, embedded text track via ffmpeg, or cached ASR .srt)
  // Note: If embedded tracks are ONLY Blu-ray PGS / DVD VobSub bitmaps, skip bitmap extraction and use AI Look-Ahead!
  let subtitle = null;
  let bitmapOnlySubtitles = false;
  const curSettings = localStore.getSettings();
  const activeSourceLang = curSettings.sourceLang || "en";
  try {
    subtitle =
      (await autoExtractor.resolveForMedia(filePath)) || loadCachedSrt(filePath, activeSourceLang);
  } catch (_) {
    subtitle = loadCachedSrt(filePath, activeSourceLang);
  }
  if (!subtitle && info.hasSubtitles && !info.hasTextSubtitles) {
    bitmapOnlySubtitles = true;
  }

  const audioTrackIndex =
    resume && resume.audioTrackIndex < (info.audioTracks || []).length
      ? resume.audioTrackIndex
      : 0;
  const needsRemuxForTrack = Boolean(info.needsRemux) || audioTrackIndex > 0;

  return {
    ok: true,
    isNetwork: false,
    filePath,
    fileName: path.basename(filePath),
    info,
    streamUrl: needsRemuxForTrack
      ? `${media.remuxBaseUrl}?start=0&audio=${audioTrackIndex}`
      : media.directUrl,
    directUrl: media.directUrl,
    remuxBaseUrl: media.remuxBaseUrl,
    needsRemux: needsRemuxForTrack,
    audioTrackIndex,
    subtitle: subtitle || null,
    bitmapOnlySubtitles,
    resume: resume || null,
    siblings,
  };
}

function setupIpc() {
  ipcMain.handle("ds:load-init", () => {
    const settings = localStore.getSettings();
    const pairId = getPairId(settings.sourceLang, settings.targetLang);
    const languagePack = loadLanguagePack(pairId, EXT_ROOT);
    return {
      settings,
      pairId,
      pairMeta: getPairMeta(pairId),
      languagePack,
      vocab: localStore.getVocab(pairId),
      dictionary: loadSharedJson("data/de_freq_1000.json"),
      lemmaMap: loadSharedJson("data/lemma_map.json"),
      storeDir: localStore.STORE_DIR,
      initialVideoPath: getInitialVideoPath(),
      recentFiles: getRecentFiles(5),
    };
  });

  ipcMain.handle("ds:load-language-pack", (_evt, payload) => {
    const src = (payload && payload.sourceLang) || "en";
    const tgt = (payload && payload.targetLang) || "de";
    const pairId = getPairId(src, tgt);
    const meta = getPairMeta(pairId);
    const settings = localStore.saveSettings({ sourceLang: meta.source, targetLang: meta.target });
    const languagePack = loadLanguagePack(pairId, EXT_ROOT);
    return {
      ok: true,
      pairId,
      pairMeta: meta,
      languagePack,
      vocab: localStore.getVocab(pairId),
      settings,
    };
  });

  ipcMain.handle("ds:align-cues", async (_evt, payload) => {
    try {
      const settings = localStore.getSettings();
      const pairId =
        (payload && payload.pairId) || getPairId(settings.sourceLang, settings.targetLang);
      return await alignCueBatch({
        mediaId: (payload && payload.mediaId) || "session",
        pairId,
        cues: (payload && payload.cues) || [],
        settings,
      });
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : "Context alignment failed" };
    }
  });

  ipcMain.handle("ds:save-settings", (_evt, patch) => {
    return localStore.saveSettings(patch);
  });

  ipcMain.handle("ds:save-vocab", (_evt, payload) => {
    const isWrapped = payload && typeof payload === "object" && payload.__pairId !== undefined;
    const pairId = isWrapped ? payload.__pairId : undefined;
    const vocabObj = isWrapped ? payload.vocab : payload;
    const merged = localStore.mergeAndSaveVocab(vocabObj, pairId);
    if (syncServer && (!pairId || pairId === "en->de")) {
      syncServer.notifyClients("sync_requested", {
        syncedAt: Date.now(),
        wordCount: Object.keys(merged).length,
      });
    }
    return merged;
  });

  ipcMain.handle("ds:get-vocab", (_evt, pairId) => {
    return localStore.getVocab(pairId);
  });

  ipcMain.handle("ds:sync-now", () => {
    if (syncServer) {
      return syncServer.triggerDesktopSync();
    }
    const vocab = localStore.getVocab();
    return { ok: true, vocab, wordCount: Object.keys(vocab).length, syncedAt: Date.now() };
  });

  ipcMain.handle("ds:pick-videos", async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Open Local Video File(s)",
      filters: [
        { name: "Video Files", extensions: ["mp4", "mkv", "webm", "mov", "avi", "m4v", "ts"] },
        { name: "All Files", extensions: ["*"] },
      ],
      properties: ["openFile", "multiSelections"],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) return null;
    const first = await openVideoFile(res.filePaths[0]);
    return {
      first,
      selectedPaths: res.filePaths.map((p) => ({ filePath: p, fileName: path.basename(p) })),
    };
  });

  ipcMain.handle("ds:open-video-path", async (_evt, filePath) => {
    return openVideoFile(filePath);
  });

  ipcMain.handle("ds:open-network-stream", async (_evt, rawUrl) => {
    const url = String(rawUrl || "").trim();
    if (!/^(https?|rtsp|rtmp):\/\//i.test(url)) {
      return { ok: false, error: "Enter a valid http://, https://, rtsp://, or .m3u8 URL." };
    }
    if (lookahead) lookahead.cancelJob();
    const isDirectWeb = /\.(mp4|webm|m4v)(\?|$)/i.test(url);
    const streamUrl = isDirectWeb ? url : mediaServer.getNetworkProxyUrl(url);
    return {
      ok: true,
      isNetwork: true,
      filePath: url,
      fileName: url.split("/").pop().split("?")[0] || url,
      info: {
        duration: 0,
        audioTracks: [],
        subtitleTracks: [],
        chapters: [],
        needsRemux: !isDirectWeb,
      },
      streamUrl,
      directUrl: url,
      remuxBaseUrl: "",
      needsRemux: !isDirectWeb,
      audioTrackIndex: 0,
      subtitle: null,
      bitmapOnlySubtitles: false,
      resume: null,
      siblings: [],
    };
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

  ipcMain.handle("ds:extract-sub-track", async (_evt, payload) => {
    if (!payload || !payload.filePath) return { ok: false, error: "No active file" };
    const content = await extractSubtitleTrackByIndex(payload.filePath, payload.subIndex);
    if (!content) {
      return {
        ok: false,
        error: "Track could not be extracted as text (may be image-based PGS/VobSub) — use AI Look-Ahead!",
      };
    }
    return {
      ok: true,
      source: "embedded-ffmpeg",
      filePath: payload.filePath,
      fileName: `Track #${Number(payload.subIndex) + 1}`,
      content,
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

  ipcMain.handle("ds:save-snapshot", async (_evt, payload) => {
    if (!mainWindow || !payload || !payload.pngDataUrl) return { ok: false };
    const base = String(payload.defaultName || "snapshot").replace(/\.[^.]+$/, "");
    const res = await dialog.showSaveDialog(mainWindow, {
      title: "Save Video Frame Snapshot (.png)",
      defaultPath: `${base}_snapshot.png`,
      filters: [{ name: "PNG Image", extensions: ["png"] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    const b64 = String(payload.pngDataUrl).replace(/^data:image\/png;base64,/, "");
    fs.writeFileSync(res.filePath, Buffer.from(b64, "base64"));
    return { ok: true, filePath: res.filePath };
  });

  ipcMain.on("ds:save-resume", (_evt, payload) => {
    if (payload && payload.filePath && !/^(https?|rtsp|rtmp):\/\//i.test(payload.filePath)) {
      saveResumePosition(
        payload.filePath,
        payload.position,
        payload.duration,
        payload.audioTrackIndex
      );
    }
  });

  ipcMain.handle("ds:start-lookahead", async (_evt, payload) => {
    if (!lookahead || !payload || !payload.filePath) {
      return { ok: false, error: "No active video file" };
    }
    const settings = localStore.getSettings();
    const sourceLang = (payload && payload.sourceLang) || settings.sourceLang || "en";
    return lookahead.startForFile(payload.filePath, payload.duration, {
      startAtSec: payload.startAtSec || 0,
      audioTrackIndex: payload.audioTrackIndex || 0,
      device: settings.asrDevice || "cpu",
      sourceLang,
    });
  });

  ipcMain.on("ds:lookahead-seek", (_evt, seconds) => {
    if (lookahead) {
      lookahead.notifySeek(seconds);
    }
  });

  ipcMain.handle("ds:speak-german", async (_evt, payload) => {
    const text = typeof payload === "string" ? payload : payload && payload.text;
    const locale = typeof payload === "object" && payload && payload.locale ? payload.locale : "de-DE";
    return getTtsAudio(text, { locale });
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
  if (process.platform === "win32" && typeof app.setAppUserModelId === "function") {
    app.setAppUserModelId("com.deutschstream.player");
  }
  if (process.platform === "darwin" && app.dock && typeof app.dock.setIcon === "function") {
    const pngIcon = path.join(__dirname, "build", "icon.png");
    if (fs.existsSync(pngIcon)) {
      app.dock.setIcon(nativeImage.createFromPath(pngIcon));
    }
  }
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
