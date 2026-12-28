"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dsDesktop", {
  loadInit: () => ipcRenderer.invoke("ds:load-init"),
  saveSettings: (patch) => ipcRenderer.invoke("ds:save-settings", patch),
  saveVocab: (vocab) => ipcRenderer.invoke("ds:save-vocab", vocab),
  getVocab: () => ipcRenderer.invoke("ds:get-vocab"),
  syncNow: () => ipcRenderer.invoke("ds:sync-now"),
  pickSubtitle: () => ipcRenderer.invoke("ds:pick-subtitle"),
  initWhisper: () => ipcRenderer.invoke("ds:whisper-init"),
  transcribeAudio: (pcmFloat32) => ipcRenderer.invoke("ds:transcribe-audio", pcmFloat32),
  setInteractive: (interactive) => ipcRenderer.send("ds:set-interactive", Boolean(interactive)),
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
  onWhisperProgress: (cb) => {
    const handler = (_evt, info) => cb(info);
    ipcRenderer.on("ds:whisper-progress", handler);
    return () => ipcRenderer.removeListener("ds:whisper-progress", handler);
  },
});
