"use strict";

const fs = require("fs");
const path = require("path");
const localStore = require("../store/localStore");
const { getPairMeta } = require("./languageRegistry");

const BUNDLED_PACKS_DIR = path.resolve(__dirname, "..", "data", "packs");
const USER_PACKS_DIR = path.join(localStore.STORE_DIR, "packs");

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (_) {
    return null;
  }
}

/**
 * Loads a complete language pack for a pairId (e.g. "en->de", "en->es", "ur->de"):
 * - For "en->de": merges base extension/data/de_freq_1000.json + lemma_map.json + en-de-senses.json!
 * - For other pairs: loads bundled desktop/data/packs/<file> and merges any user-generated
 *   5,000-word Kaikki pack from ~/.deutschstream/packs/<src>-<tgt>.json on top!
 */
function loadLanguagePack(pairId, extRoot) {
  const meta = getPairMeta(pairId);
  const slug = `${meta.source}-${meta.target}`;
  const userPackPath = path.join(USER_PACKS_DIR, `${slug}.json`);
  const userPack = readJsonSafe(userPackPath);

  if (meta.usesBaseGermanDict) {
    const baseDict = readJsonSafe(path.join(extRoot, "data", "de_freq_1000.json")) || {};
    const baseLemma = readJsonSafe(path.join(extRoot, "data", "lemma_map.json")) || {};
    const overlay = readJsonSafe(path.join(BUNDLED_PACKS_DIR, meta.packFile)) || {};

    return {
      pairId: meta.id,
      source: meta.source,
      target: meta.target,
      entries: { ...baseDict, ...((userPack && userPack.entries) || {}) },
      sensesOverlay: { ...(overlay.sensesOverlay || {}), ...((userPack && userPack.sensesOverlay) || {}) },
      phrases: { ...(overlay.phrases || {}), ...((userPack && userPack.phrases) || {}) },
      lemmaMap: { ...baseLemma, ...((userPack && userPack.lemmaMap) || {}) },
    };
  }

  const bundled = readJsonSafe(path.join(BUNDLED_PACKS_DIR, meta.packFile)) || {};
  return {
    pairId: meta.id,
    source: meta.source,
    target: meta.target,
    entries: { ...(bundled.entries || {}), ...((userPack && userPack.entries) || {}) },
    sensesOverlay: { ...(bundled.sensesOverlay || {}), ...((userPack && userPack.sensesOverlay) || {}) },
    phrases: { ...(bundled.phrases || {}), ...((userPack && userPack.phrases) || {}) },
    lemmaMap: { ...(bundled.lemmaMap || {}), ...((userPack && userPack.lemmaMap) || {}) },
  };
}

module.exports = {
  BUNDLED_PACKS_DIR,
  USER_PACKS_DIR,
  loadLanguagePack,
};
