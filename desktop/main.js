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
} = require("electron");

const localStore = require("./store/localStore");
const { SyncManager } = require("./bridges/syncManager");

const EXT_ROOT = path.resolve(__dirname, "..", "extension");

let mainWindow = null;
let tray = null;
let syncManager = null;
let isInteractive = false;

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
  if (next === isInteractive) return;
  isInteractive = next;
  if (next) {
    mainWindow.setIgnoreMouseEvents(false);
  } else {
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
  }
}

function createHudWindow() {
  const display = screen.getPrimaryDisplay();
  const bounds = display.bounds;

  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    hasShadow: false,
    focusable: true,
    skipTaskbar: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Stay above fullscreen desktop media players on macOS & Windows
  try {
    mainWindow.setAlwaysOnTop(true, "screen-saver", 1);
    mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch (_) {}

  mainWindow.setIgnoreMouseEvents(true, { forward: true });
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
  // Temporarily allow interaction while dialog is open
  setClickThrough(true);
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Select English Subtitle File (.srt or .vtt)",
    filters: [
      { name: "Subtitles", extensions: ["srt", "vtt"] },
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
    const content = fs.readFileSync(filePath, "utf8");
    return {
      filePath,
      fileName: path.basename(filePath),
      content,
    };
  } catch (err) {
    console.error("[DeutschStream Desktop] Failed reading subtitle file:", err);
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
    return localStore.mergeAndSaveVocab(vocab);
  });

  ipcMain.handle("ds:get-vocab", () => {
    return localStore.getVocab();
  });

  ipcMain.handle("ds:pick-subtitle", () => {
    return pickSubtitleFile();
  });

  ipcMain.on("ds:set-interactive", (_evt, interactive) => {
    setClickThrough(interactive);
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
  localStore.getSettings(); // ensures directory exists on first write
  fs.watchFile(localStore.VOCAB_FILE, { interval: 2000 }, () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("ds:vocab-updated", localStore.getVocab());
    }
  });
}

app.whenReady().then(() => {
  setupIpc();
  createHudWindow();
  createTray();
  setupExternalVocabWatcher();

  syncManager = new SyncManager(localStore.getSettings(), (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("ds:player-state", state);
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
  if (syncManager) syncManager.stop();
  fs.unwatchFile(localStore.VOCAB_FILE);
});

app.on("window-all-closed", () => {
  app.quit();
});
