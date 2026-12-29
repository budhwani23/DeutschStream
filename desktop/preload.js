"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("dsPlayer", {
  loadInit: () => ipcRenderer.invoke("ds:load-init"),
  saveSettings: (patch) => ipcRenderer.invoke("ds:save-settings", patch),
  saveVocab: (vocab) => ipcRenderer.invoke("ds:save-vocab", vocab),
  getVocab: () => ipcRenderer.invoke("ds:get-vocab"),
  syncNow: () => ipcRenderer.invoke("ds:sync-now"),

  pickVideo: () => ipcRenderer.invoke("ds:pick-video"),
  openVideoPath: (filePath) => ipcRenderer.invoke("ds:open-video-path", filePath),
  pickSubtitle: () => ipcRenderer.invoke("ds:pick-subtitle"),
  exportSrt: (cues, defaultName) => ipcRenderer.invoke("ds:export-srt", { cues, defaultName }),
  notifySeek: (seconds) => ipcRenderer.send("ds:lookahead-seek", Number(seconds) || 0),
  startLookahead: (filePath, duration, startAtSec) =>
    ipcRenderer.invoke("ds:start-lookahead", { filePath, duration, startAtSec }),
  toggleFullscreen: () => ipcRenderer.invoke("ds:toggle-fullscreen"),
  getPathForFile: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === "function") {
        return webUtils.getPathForFile(file);
      }
      return (file && file.path) || "";
    } catch (_) {
      return (file && file.path) || "";
    }
  },

  onVocabUpdated: (cb) => {
    const handler = (_evt, vocab) => cb(vocab);
    ipcRenderer.on("ds:vocab-updated", handler);
    return () => ipcRenderer.removeListener("ds:vocab-updated", handler);
  },
  onSyncStatus: (cb) => {
    const handler = (_evt, meta) => cb(meta);
    ipcRenderer.on("ds:sync-status", handler);
    return () => ipcRenderer.removeListener("ds:sync-status", handler);
  },
  onLookaheadProgress: (cb) => {
    const handler = (_evt, info) => cb(info);
    ipcRenderer.on("ds:lookahead-progress", handler);
    return () => ipcRenderer.removeListener("ds:lookahead-progress", handler);
  },
  onLookaheadCues: (cb) => {
    const handler = (_evt, payload) => cb(payload);
    ipcRenderer.on("ds:lookahead-cues", handler);
    return () => ipcRenderer.removeListener("ds:lookahead-cues", handler);
  },
  onOpenInitialVideo: (cb) => {
    const handler = (_evt, filePath) => cb(filePath);
    ipcRenderer.on("ds:open-initial-video", handler);
    return () => ipcRenderer.removeListener("ds:open-initial-video", handler);
  },
});
