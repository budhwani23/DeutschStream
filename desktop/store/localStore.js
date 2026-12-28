"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const STORE_DIR = process.env.DEUTSCHSTREAM_DATA_DIR || path.join(os.homedir(), ".deutschstream");
const VOCAB_FILE = path.join(STORE_DIR, "vocab.json");
const SETTINGS_FILE = path.join(STORE_DIR, "settings.json");

const DEFAULT_SETTINGS = {
  enabled: true,
  immersionPercent: 10,
  quizIntervalMinutes: 5,
  playerMode: "auto", // "auto" | "vlc" | "mpv" | "kodi" | "manual"
  vlcHost: "127.0.0.1",
  vlcPort: 8080,
  vlcPassword: "deutschstream",
  mpvSocketPath:
    process.platform === "win32" ? "\\\\.\\pipe\\mpvsocket" : "/tmp/mpvsocket",
  kodiHost: "127.0.0.1",
  kodiPort: 8081,
  kodiUser: "kodi",
  kodiPassword: "",
  // Live Audio ASR defaults (Parakeet TDT 0.6B v2 offline + CPU/GPU/Hybrid/Cloud switcher)
  asrPreset: "parakeet-gpu", // "parakeet-gpu" | "parakeet-cpu" | "hybrid-gpu" | "hybrid-cpu" | "zipformer-cpu" | "deepgram-cloud"
  asrBeamWidth: 8,
  asrEnablePunctuation: true,
  asrHotwords: "",
  deepgramApiKey: "",
  deepgramModel: "nova-2",
  deepgramRegion: "auto", // "auto" | "eu" | "us"
  openSubtitlesApiKey: "",
};

function ensureDir() {
  if (!fs.existsSync(STORE_DIR)) {
    fs.mkdirSync(STORE_DIR, { recursive: true });
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    return raw.trim() ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  ensureDir();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

function mergeScenes(scenesA, scenesB) {
  const combined = [...(Array.isArray(scenesA) ? scenesA : []), ...(Array.isArray(scenesB) ? scenesB : [])];
  const deduped = [];
  for (const s of combined) {
    if (!s || !s.sentence) continue;
    const exists = deduped.some(
      (d) =>
        d.sentence === s.sentence &&
        Math.abs((Number(d.timestamp) || 0) - (Number(s.timestamp) || 0)) < 1
    );
    if (!exists) deduped.push(s);
  }
  return deduped.slice(-3);
}

/**
 * Conflict-free merge between two vocab maps (e.g., Chrome extension & Desktop HUD).
 * Keeps the fresher test state (higher lastTestedAt or timesTested), max timesSeen,
 * and merges up to 3 unique scene contexts per lemma.
 */
function mergeVocabMaps(localVocab, incomingVocab) {
  const merged = {};
  const keys = new Set([
    ...Object.keys(localVocab || {}),
    ...Object.keys(incomingVocab || {}),
  ]);

  for (const lemma of keys) {
    const a = localVocab && localVocab[lemma];
    const b = incomingVocab && incomingVocab[lemma];
    if (!a) {
      merged[lemma] = { ...b };
      continue;
    }
    if (!b) {
      merged[lemma] = { ...a };
      continue;
    }

    const aTime = Number(a.lastTestedAt) || 0;
    const bTime = Number(b.lastTestedAt) || 0;
    const aTests = Number(a.timesTested) || 0;
    const bTests = Number(b.timesTested) || 0;

    const primary =
      bTime > aTime || (bTime === aTime && bTests > aTests) ? b : a;
    const secondary = primary === b ? a : b;

    merged[lemma] = {
      ...secondary,
      ...primary,
      german: primary.german || secondary.german || "",
      english: primary.english || secondary.english || "",
      timesSeen: Math.max(Number(a.timesSeen) || 0, Number(b.timesSeen) || 0),
      timesTested: Math.max(aTests, bTests),
      scenes: mergeScenes(secondary.scenes, primary.scenes),
    };
  }

  return merged;
}

function getVocab() {
  return readJsonSafe(VOCAB_FILE, {});
}

function setVocab(vocab) {
  writeJsonAtomic(VOCAB_FILE, vocab || {});
  return vocab || {};
}

function mergeAndSaveVocab(incomingVocab) {
  const current = getVocab();
  const merged = mergeVocabMaps(current, incomingVocab || {});
  writeJsonAtomic(VOCAB_FILE, merged);
  return merged;
}

function getSettings() {
  const saved = readJsonSafe(SETTINGS_FILE, {});
  return { ...DEFAULT_SETTINGS, ...saved };
}

function saveSettings(patch) {
  const next = { ...getSettings(), ...(patch || {}) };
  writeJsonAtomic(SETTINGS_FILE, next);
  return next;
}

module.exports = {
  STORE_DIR,
  VOCAB_FILE,
  SETTINGS_FILE,
  DEFAULT_SETTINGS,
  getVocab,
  setVocab,
  mergeVocabMaps,
  mergeAndSaveVocab,
  getSettings,
  saveSettings,
};
