"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

function resolveStoreDir() {
  if (process.env.LINGUASTREAM_DATA_DIR) return process.env.LINGUASTREAM_DATA_DIR;
  if (process.env.DEUTSCHSTREAM_DATA_DIR) return process.env.DEUTSCHSTREAM_DATA_DIR;
  const legacyDir = path.join(os.homedir(), ".deutschstream");
  const nextDir = path.join(os.homedir(), ".linguastream");
  // Preserve existing users' ~/.deutschstream vocab, models & history seamlessly!
  if (fs.existsSync(legacyDir) && !fs.existsSync(nextDir)) return legacyDir;
  return nextDir;
}

const STORE_DIR = resolveStoreDir();
const VOCAB_FILE = path.join(STORE_DIR, "vocab.json");
const SETTINGS_FILE = path.join(STORE_DIR, "settings.json");

const DEFAULT_SETTINGS = {
  enabled: true,
  sourceLang: "en",
  targetLang: "de",
  hindustaniScript: "native", // "native" | "urdu" | "hindi" | "roman"
  immersionPercent: 20,
  quizIntervalMinutes: 5,
  asrDevice: "cpu", // "cpu" | "gpu"
  contextAlignerMode: "heuristic", // "heuristic" | "ollama" | "openai"
  ollamaUrl: "http://127.0.0.1:11434",
  ollamaModel: "qwen2.5:3b",
  llmBaseUrl: "https://api.openai.com/v1",
  llmModel: "gpt-4o-mini",
  llmApiKey: "",
  autoTranscribe: true,
  autoNextEpisode: true,
  playbackRate: 1.0,
  volume: 1.0, // Supports 0.0 -> 2.0 (200% VLC audio boost)
  eqPreset: "flat", // "flat" | "dialogue" | "cinema" | "night"
  eqBands: [0, 0, 0, 0, 0], // dB gain for [60Hz, 230Hz, 910Hz, 3.6kHz, 14kHz]
  aspectMode: "fit", // "fit" | "fill" | "16:9" | "21:9" | "4:3" | "stretch"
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

function getVocabFileForPair(pairId) {
  const clean = String(pairId || "en->de").toLowerCase().replace(/[^a-z0-9>-]/g, "");
  // Keep default English -> German mapped directly to vocab.json for 100% Chrome Sync compatibility!
  if (!clean || clean === "en->de") return VOCAB_FILE;
  const slug = clean.replace("->", "-");
  return path.join(STORE_DIR, `vocab-${slug}.json`);
}

function getVocab(pairId) {
  return readJsonSafe(getVocabFileForPair(pairId), {});
}

function setVocab(vocab, pairId) {
  writeJsonAtomic(getVocabFileForPair(pairId), vocab || {});
  return vocab || {};
}

function mergeAndSaveVocab(incomingVocab, pairId) {
  const file = getVocabFileForPair(pairId);
  const current = readJsonSafe(file, {});
  const merged = mergeVocabMaps(current, incomingVocab || {});
  writeJsonAtomic(file, merged);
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
  getVocabFileForPair,
  getVocab,
  setVocab,
  mergeAndSaveVocab,
  mergeVocabMaps,
  getSettings,
  saveSettings,
};
