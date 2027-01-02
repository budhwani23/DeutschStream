"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("dsPlayer", {
  loadInit: () => ipcRenderer.invoke("ds:load-init"),
  loadLanguagePack: (sourceLang, targetLang) =>
    ipcRenderer.invoke("ds:load-language-pack", { sourceLang, targetLang }),
  alignCues: (mediaId, pairId, cues) =>
    ipcRenderer.invoke("ds:align-cues", { mediaId, pairId, cues }),
  saveSettings: (patch) => ipcRenderer.invoke("ds:save-settings", patch),
  saveVocab: (vocab, pairId) =>
    ipcRenderer.invoke("ds:save-vocab", pairId ? { __pairId: pairId, vocab } : vocab),
  getVocab: (pairId) => ipcRenderer.invoke("ds:get-vocab", pairId),
  syncNow: () => ipcRenderer.invoke("ds:sync-now"),

  pickVideos: () => ipcRenderer.invoke("ds:pick-videos"),
  openVideoPath: (filePath) => ipcRenderer.invoke("ds:open-video-path", filePath),
  openNetworkStream: (url) => ipcRenderer.invoke("ds:open-network-stream", url),
  pickSubtitle: () => ipcRenderer.invoke("ds:pick-subtitle"),
  extractSubtitleTrack: (filePath, subIndex) =>
    ipcRenderer.invoke("ds:extract-sub-track", { filePath, subIndex }),
  exportSrt: (cues, defaultName) => ipcRenderer.invoke("ds:export-srt", { cues, defaultName }),
  saveSnapshot: (pngDataUrl, defaultName) =>
    ipcRenderer.invoke("ds:save-snapshot", { pngDataUrl, defaultName }),
  saveResume: (filePath, position, duration, audioTrackIndex) =>
    ipcRenderer.send("ds:save-resume", { filePath, position, duration, audioTrackIndex }),
  notifySeek: (seconds) => ipcRenderer.send("ds:lookahead-seek", Number(seconds) || 0),
  startLookahead: (filePath, duration, startAtSec, audioTrackIndex, sourceLang) =>
    ipcRenderer.invoke("ds:start-lookahead", {
      filePath,
      duration,
      startAtSec,
      audioTrackIndex: audioTrackIndex || 0,
      sourceLang: sourceLang || "en",
    }),
  getGermanAudio: (text, locale) =>
    ipcRenderer.invoke("ds:speak-german", { text, locale: locale || "de-DE" }),
  getTtsAudio: (text, locale) =>
    ipcRenderer.invoke("ds:speak-german", { text, locale: locale || "de-DE" }),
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
});
