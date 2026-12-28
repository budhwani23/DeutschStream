"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dsDesktop", {
  loadInit: () => ipcRenderer.invoke("ds:load-init"),
  saveSettings: (patch) => ipcRenderer.invoke("ds:save-settings", patch),
  saveVocab: (vocab) => ipcRenderer.invoke("ds:save-vocab", vocab),
  getVocab: () => ipcRenderer.invoke("ds:get-vocab"),
  syncNow: () => ipcRenderer.invoke("ds:sync-now"),
  pickSubtitle: () => ipcRenderer.invoke("ds:pick-subtitle"),
  searchOnlineSubtitles: (query) => ipcRenderer.invoke("ds:search-online-sub", query),
  downloadOnlineSubtitle: (fileId, fileName) =>
    ipcRenderer.invoke("ds:download-online-sub", { fileId, fileName }),
  startAsr: (overrideConfig) => ipcRenderer.invoke("ds:asr-start", overrideConfig || null),
  sendAsrFrame: (samples, sampleRate) =>
    ipcRenderer.send("ds:asr-frame", { samples, sampleRate: sampleRate || 16000 }),
  stopAsr: () => ipcRenderer.send("ds:asr-stop"),
  setInteractive: (interactive) => ipcRenderer.send("ds:set-interactive", Boolean(interactive)),
  focusWindow: () => ipcRenderer.send("ds:focus-window"),
  readClipboard: () => ipcRenderer.invoke("ds:read-clipboard"),
  playerCommand: (action, value) => ipcRenderer.invoke("ds:player-command", { action, value }),
  quit: () => ipcRenderer.send("ds:quit"),

  onPlayerState: (cb) => {
    const handler = (_evt, state) => cb(state);
    ipcRenderer.on("ds:player-state", handler);
    return () => ipcRenderer.removeListener("ds:player-state", handler);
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
  onToggleBar: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("ds:toggle-bar", handler);
    return () => ipcRenderer.removeListener("ds:toggle-bar", handler);
  },
  onOpenSummary: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("ds:open-summary", handler);
    return () => ipcRenderer.removeListener("ds:open-summary", handler);
  },
  onToggleManualPlay: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("ds:toggle-manual-play", handler);
    return () => ipcRenderer.removeListener("ds:toggle-manual-play", handler);
  },
  onSubtitleLoaded: (cb) => {
    const handler = (_evt, data) => cb(data);
    ipcRenderer.on("ds:subtitle-loaded", handler);
    return () => ipcRenderer.removeListener("ds:subtitle-loaded", handler);
  },
  onAsrProgress: (cb) => {
    const handler = (_evt, info) => cb(info);
    ipcRenderer.on("ds:asr-progress", handler);
    return () => ipcRenderer.removeListener("ds:asr-progress", handler);
  },
  onAsrTranscript: (cb) => {
    const handler = (_evt, payload) => cb(payload);
    ipcRenderer.on("ds:asr-transcript", handler);
    return () => ipcRenderer.removeListener("ds:asr-transcript", handler);
  },
});
