"use strict";

/**
 * LinguaStream Universal Concept Hub Compiler
 *
 * Compiles ANY (sourceLang -> targetLang) language pair on the fly (<2ms) from a single
 * shared multi-language concept table (`desktop/data/concepts.json`).
 *
 * - 7 languages (en, de, es, it, ur, hi, ar) = all 42 ordered language pairs automatically!
 * - Concepts sharing the same source word (e.g. EN "bank" = finance vs river; UR "کل" / HI "कल"
 *   = yesterday vs tomorrow; EN "right" = correct vs direction) automatically compile into
 *   multi-sense WSD entries (`senses[]`) with per-language context hints!
 */

const fs = require("fs");
const path = require("path");
const { normalizeSourceToken } = require("./languageRegistry");

const CONCEPTS_FILE = path.resolve(__dirname, "..", "data", "concepts.json");
let cachedConcepts = null;

function loadConceptsData(filePath = CONCEPTS_FILE) {
  if (filePath === CONCEPTS_FILE && cachedConcepts) return cachedConcepts;
  if (!fs.existsSync(filePath)) return [];
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const list = Array.isArray(parsed.concepts) ? parsed.concepts : Array.isArray(parsed) ? parsed : [];
  if (filePath === CONCEPTS_FILE) cachedConcepts = list;
  return list;
}

/**
 * Compiles a complete MultiReplacerEngine pack for ANY (sourceLang -> targetLang) pair.
 */
function compilePairFromConcepts(sourceLang, targetLang, conceptsInput) {
  const src = String(sourceLang || "en").toLowerCase();
  const tgt = String(targetLang || "de").toLowerCase();
  const concepts = Array.isArray(conceptsInput) ? conceptsInput : loadConceptsData();

  // Group concepts by normalized source word to detect polysemy automatically!
  const bySourceKey = new Map(); // normSrcWord -> Array<{ concept, srcForm, tgtForm }>
  const lemmaMap = {};

  for (const concept of concepts) {
    if (!concept || !concept.forms) continue;
    const srcForm = concept.forms[src];
    const tgtForm = concept.forms[tgt];
    if (!srcForm || !srcForm.word || !tgtForm || !tgtForm.word) continue;

    const normKey = normalizeSourceToken(srcForm.word, src);
    if (!normKey) continue;

    if (!bySourceKey.has(normKey)) bySourceKey.set(normKey, []);
    bySourceKey.get(normKey).push({ concept, srcForm, tgtForm });

    // Register source inflections -> normKey in lemmaMap
    if (Array.isArray(srcForm.inflections)) {
      for (const inf of srcForm.inflections) {
        const normInf = normalizeSourceToken(inf, src);
        if (normInf && normInf !== normKey && !lemmaMap[normInf]) {
          lemmaMap[normInf] = normKey;
        }
      }
    }
  }

  const entries = {};
  for (const [normKey, group] of bySourceKey.entries()) {
    // Sort so default / lowest-rank sense comes first
    group.sort((a, b) => (a.concept.rank || 500) - (b.concept.rank || 500));
    const primary = group[0];
    const pTgt = primary.tgtForm;
    const pPos = primary.concept.pos || "noun";

    const entry = {
      target: pTgt.word,
      article: pTgt.article || "",
      lemma: String(pTgt.lemma || pTgt.word).toLowerCase(),
      pos: pPos,
      rank: Number(primary.concept.rank) || 100,
      gloss: primary.concept.gloss || "",
    };

    if (group.length > 1) {
      // Polysemous word in source language -> emit WSD senses[] with source-language context hints!
      const uniqueSenses = [];
      const seenTgt = new Set();
      for (let i = 0; i < group.length; i++) {
        const { concept, tgtForm } = group[i];
        const tWord = tgtForm.word;
        const tKey = `${tWord.toLowerCase()}|${concept.gloss || ""}`;
        if (seenTgt.has(tKey)) continue;
        seenTgt.add(tKey);

        const langHints = (concept.contextHints && concept.contextHints[src]) || [];
        const langPrevHints = (concept.prevHints && concept.prevHints[src]) || [];
        const langNextHints = (concept.nextHints && concept.nextHints[src]) || [];

        uniqueSenses.push({
          target: tWord,
          article: tgtForm.article || "",
          lemma: String(tgtForm.lemma || tWord).toLowerCase(),
          pos: concept.pos || pPos,
          gloss: concept.gloss || "",
          hints: langHints.map((h) => normalizeSourceToken(h, src)).filter(Boolean),
          prevHints: langPrevHints.map((h) => normalizeSourceToken(h, src)).filter(Boolean),
          nextHints: langNextHints.map((h) => normalizeSourceToken(h, src)).filter(Boolean),
          default: i === 0,
        });
      }
      if (uniqueSenses.length > 1) {
        entry.senses = uniqueSenses;
      }
    }

    entries[normKey] = entry;
  }

  return {
    version: 2,
    pairId: `${src}->${tgt}`,
    source: src,
    target: tgt,
    entries,
    phrases: {},
    lemmaMap,
  };
}

module.exports = {
  CONCEPTS_FILE,
  loadConceptsData,
  compilePairFromConcepts,
};
