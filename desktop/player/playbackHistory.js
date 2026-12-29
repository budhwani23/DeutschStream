"use strict";

const fs = require("fs");
const path = require("path");
const localStore = require("../store/localStore");

const HISTORY_FILE = path.join(localStore.STORE_DIR, "playback-history.json");
const VIDEO_EXTS = new Set([".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".ts", ".m2ts"]);
const MAX_ENTRIES = 250;

function readHistoryMap() {
  try {
    if (!fs.existsSync(HISTORY_FILE)) return {};
    const raw = fs.readFileSync(HISTORY_FILE, "utf8");
    return raw.trim() ? JSON.parse(raw) : {};
  } catch (_) {
    return {};
  }
}

function writeHistoryMap(map) {
  try {
    if (!fs.existsSync(localStore.STORE_DIR)) {
      fs.mkdirSync(localStore.STORE_DIR, { recursive: true });
    }
    const entries = Object.entries(map || {});
    entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    const trimmed = Object.fromEntries(entries.slice(0, MAX_ENTRIES));
    const tmp = `${HISTORY_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2), "utf8");
    fs.renameSync(tmp, HISTORY_FILE);
  } catch (_) {}
}

function getResumeEntry(filePath) {
  if (!filePath) return null;
  const map = readHistoryMap();
  const entry = map[path.resolve(filePath)];
  if (!entry) return null;
  const pos = Number(entry.position) || 0;
  const dur = Number(entry.duration) || 0;
  // Don't resume if within first 3s or last 10s (already finished)
  if (pos < 3 || (dur > 20 && pos >= dur - 10)) return null;
  return entry;
}

function saveResumePosition(filePath, position, duration, audioTrackIndex) {
  if (!filePath) return;
  const key = path.resolve(filePath);
  const map = readHistoryMap();
  const pos = Math.max(0, Number(position) || 0);
  const dur = Math.max(0, Number(duration) || 0);
  map[key] = {
    position: Number(pos.toFixed(2)),
    duration: Number(dur.toFixed(2)),
    audioTrackIndex: Math.max(0, Number(audioTrackIndex) || 0),
    updatedAt: Date.now(),
  };
  writeHistoryMap(map);
}

/**
 * Natural-sorted sibling video files in the same folder (great for TV seasons!).
 */
function scanSiblingVideos(filePath) {
  if (!filePath) return [];
  try {
    const dir = path.dirname(path.resolve(filePath));
    if (!fs.existsSync(dir)) return [];
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    return fs
      .readdirSync(dir)
      .filter((name) => VIDEO_EXTS.has(path.extname(name).toLowerCase()))
      .sort((a, b) => collator.compare(a, b))
      .map((name) => ({
        filePath: path.join(dir, name),
        fileName: name,
      }));
  } catch (_) {
    return [];
  }
}

function getRecentFiles(limit = 5) {
  const map = readHistoryMap();
  return Object.entries(map)
    .map(([filePath, meta]) => ({
      filePath,
      fileName: path.basename(filePath),
      position: Number(meta && meta.position) || 0,
      duration: Number(meta && meta.duration) || 0,
      updatedAt: Number(meta && meta.updatedAt) || 0,
    }))
    .filter((item) => item.filePath && fs.existsSync(item.filePath))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(1, limit));
}

module.exports = {
  HISTORY_FILE,
  getResumeEntry,
  saveResumePosition,
  scanSiblingVideos,
  getRecentFiles,
};
