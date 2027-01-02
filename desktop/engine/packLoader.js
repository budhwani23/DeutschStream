"use strict";

const fs = require("fs");
const path = require("path");
const localStore = require("../store/localStore");
const { getPairMeta } = require("./languageRegistry");
const { compilePairFromConcepts } = require("./conceptHub");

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
 * Loads a complete language pack for ANY supported pairId (all 42 pairs across EN, DE, ES, IT, UR, HI, AR):
 *   Layer 1: Universal Concept Hub (compilePairFromConcepts) — instant WSD coverage for all 42 pairs!
 *   Layer 2: Optional rich bundled pair pack (e.g. 2,727-word en->de dictionary, en->es, en->it, etc.)
 *   Layer 3: Optional user-generated 5,000-word Kaikki pack in ~/.linguastream/packs/<src>-<tgt>.json
 */
function loadLanguagePack(pairId, extRoot) {
  const meta = getPairMeta(pairId);
  const slug = `${meta.source}-${meta.target}`;
  const conceptPack = compilePairFromConcepts(meta.source, meta.target);
  const userPack = readJsonSafe(path.join(USER_PACKS_DIR, `${slug}.json`));

  if (meta.usesBaseGermanDict) {
    const baseDict = readJsonSafe(path.join(extRoot, "data", "de_freq_1000.json")) || {};
    const baseLemma = readJsonSafe(path.join(extRoot, "data", "lemma_map.json")) || {};
    const overlay = meta.packFile ? readJsonSafe(path.join(BUNDLED_PACKS_DIR, meta.packFile)) || {} : {};

    return {
      pairId: meta.id,
      source: meta.source,
      target: meta.target,
      entries: {
        ...conceptPack.entries,
        ...baseDict,
        ...((userPack && userPack.entries) || {}),
      },
      sensesOverlay: {
        ...(overlay.sensesOverlay || {}),
        ...((userPack && userPack.sensesOverlay) || {}),
      },
      phrases: {
        ...(overlay.phrases || {}),
        ...((userPack && userPack.phrases) || {}),
      },
      lemmaMap: {
        ...conceptPack.lemmaMap,
        ...baseLemma,
        ...((userPack && userPack.lemmaMap) || {}),
      },
    };
  }

  const bundled = meta.packFile ? readJsonSafe(path.join(BUNDLED_PACKS_DIR, meta.packFile)) || {} : {};
  return {
    pairId: meta.id,
    source: meta.source,
    target: meta.target,
    entries: {
      ...conceptPack.entries,
      ...(bundled.entries || {}),
      ...((userPack && userPack.entries) || {}),
    },
    sensesOverlay: {
      ...(bundled.sensesOverlay || {}),
      ...((userPack && userPack.sensesOverlay) || {}),
    },
    phrases: {
      ...(bundled.phrases || {}),
      ...((userPack && userPack.phrases) || {}),
    },
    lemmaMap: {
      ...conceptPack.lemmaMap,
      ...(bundled.lemmaMap || {}),
      ...((userPack && userPack.lemmaMap) || {}),
    },
  };
}

module.exports = {
  BUNDLED_PACKS_DIR,
  USER_PACKS_DIR,
  loadLanguagePack,
};
