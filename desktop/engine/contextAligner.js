"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const localStore = require("../store/localStore");
const { getPairMeta, normalizeSourceToken } = require("./languageRegistry");

const ALIGN_CACHE_DIR = path.join(localStore.STORE_DIR, "align-cache");

function getCueKey(cue) {
  if (!cue || !cue.text) return "";
  return `${Math.round((Number(cue.startTime) || 0) * 10)}|${String(cue.text).trim()}`;
}

function getCacheFilePath(mediaId, pairId) {
  const hash = crypto
    .createHash("sha1")
    .update(`${String(mediaId || "session")}|${String(pairId || "en->de")}`)
    .digest("hex")
    .slice(0, 24);
  return path.join(ALIGN_CACHE_DIR, `${hash}.json`);
}

function loadCachedAlignments(mediaId, pairId) {
  try {
    const p = getCacheFilePath(mediaId, pairId);
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    return parsed && typeof parsed.byCueKey === "object" ? parsed.byCueKey : {};
  } catch (_) {
    return {};
  }
}

function saveCachedAlignments(mediaId, pairId, byCueKey) {
  try {
    if (!fs.existsSync(ALIGN_CACHE_DIR)) {
      fs.mkdirSync(ALIGN_CACHE_DIR, { recursive: true });
    }
    const p = getCacheFilePath(mediaId, pairId);
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ pairId, updatedAt: Date.now(), byCueKey }, null, 2),
      "utf8"
    );
    fs.renameSync(tmp, p);
    return p;
  } catch (_) {
    return null;
  }
}

/**
 * Builds a strict JSON-only prompt instructing a local (Ollama) or cloud LLM
 * to disambiguate word senses in full subtitle sentences and return base lemmas + articles.
 */
function buildAlignmentPrompt(cuesBatch, pairMeta) {
  const srcName = pairMeta.sourceMeta.name;
  const tgtName = pairMeta.targetMeta.name;
  const numbered = cuesBatch.map((c, idx) => `${idx}: ${String(c.text || "").replace(/\s+/g, " ").trim()}`);

  const system = [
    `You are a precise ${srcName}-to-${tgtName} bilingual subtitle aligner for language learners.`,
    `For each numbered ${srcName} subtitle sentence, identify important content words (nouns, verbs, adjectives, adverbs, and polysemous words whose meaning depends on context).`,
    `Return ONLY valid JSON with shape:`,
    `{"items":[{"i":0,"words":[{"src":"bank","target":"Ufer","article":"das","lemma":"ufer","pos":"noun","gloss":"river bank"}]}]}`,
    `Rules:`,
    `- Always pick the exact ${tgtName} meaning for THIS sentence's context (e.g. river bank vs financial bank; yesterday vs tomorrow).`,
    `- "lemma" must be the lowercase base dictionary form in ${tgtName}.`,
    `- Include grammatical "article" for nouns when applicable (e.g. der/die/das, el/la, il/lo/la/l'), else "".`,
    `- "pos" must be one of: noun, verb, adj, adv, other.`,
    `- "gloss" is a short 1-3 word disambiguation hint if the source word has multiple meanings, else "".`,
  ].join("\n");

  const user = `Align these ${srcName} sentences to ${tgtName}:\n${numbered.join("\n")}`;
  return { system, user };
}

/**
 * Safely parses raw LLM JSON (handling optional ```json code fences) into
 * Map<batchIndex, Record<normalizedSourceWord, AlignmentEntry>>.
 */
function parseAlignmentResponse(rawText, sourceLang) {
  if (!rawText || typeof rawText !== "string") return {};
  let cleaned = rawText.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) cleaned = fence[1].trim();
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (_) {
    return {};
  }

  const items = Array.isArray(parsed.items) ? parsed.items : Array.isArray(parsed) ? parsed : [];
  const byIndex = {};

  for (const item of items) {
    if (!item || typeof item.i !== "number" || !Array.isArray(item.words)) continue;
    const wordMap = {};
    for (const w of item.words) {
      if (!w || !w.src || !w.target) continue;
      const srcKey = normalizeSourceToken(String(w.src), sourceLang);
      const target = String(w.target).trim();
      if (!srcKey || !target) continue;
      wordMap[srcKey] = {
        target,
        article: String(w.article || "").trim(),
        lemma: String(w.lemma || target).trim().toLowerCase(),
        pos: ["noun", "verb", "adj", "adv", "func", "other"].includes(w.pos) ? w.pos : "other",
        gloss: String(w.gloss || "").trim().slice(0, 48),
      };
    }
    if (Object.keys(wordMap).length > 0) {
      byIndex[item.i] = wordMap;
    }
  }
  return byIndex;
}

async function callOllama(prompt, settings, signal) {
  const baseUrl = String(settings.ollamaUrl || "http://127.0.0.1:11434").replace(/\/+$/, "");
  const model = String(settings.ollamaModel || "qwen2.5:3b");
  const resp = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      format: "json",
      options: { temperature: 0.1 },
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
    }),
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Ollama HTTP ${resp.status}`);
  }
  const json = await resp.json();
  return (json && json.message && json.message.content) || "";
}

async function callOpenAiCompatible(prompt, settings, signal) {
  const apiKey = String(settings.llmApiKey || "").trim();
  if (!apiKey) {
    throw new Error("Missing LLM API key for Cloud Context Aligner");
  }
  const baseUrl = String(settings.llmBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = String(settings.llmModel || "gpt-4o-mini");

  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
    }),
    signal,
  });
  if (!resp.ok) {
    throw new Error(`LLM API HTTP ${resp.status}`);
  }
  const json = await resp.json();
  return (
    (json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) ||
    ""
  );
}

/**
 * Aligns a batch of subtitle cues using the selected Context Aligner backend
 * ("heuristic" | "ollama" | "openai"), reading/writing the permanent disk cache so
 * aligned cues render at 0 ms latency during playback and offline on rewatch!
 */
async function alignCueBatch({ mediaId, pairId, cues, settings, signal }) {
  const cfg = settings || {};
  const mode = String(cfg.contextAlignerMode || "heuristic").toLowerCase();
  const pairMeta = getPairMeta(pairId);
  const existing = loadCachedAlignments(mediaId, pairMeta.id);

  const list = Array.isArray(cues) ? cues : [];
  if (list.length === 0 || mode === "heuristic") {
    return {
      ok: true,
      mode,
      byCueKey: existing,
      alignedCount: Object.keys(existing).length,
      fromCache: true,
    };
  }

  // Only send uncached cues (up to 20 per batch) to keep latency & token cost tiny
  const uncached = [];
  for (const cue of list) {
    const key = getCueKey(cue);
    if (key && !existing[key]) {
      uncached.push({ cue, key });
      if (uncached.length >= 20) break;
    }
  }

  if (uncached.length === 0) {
    return {
      ok: true,
      mode,
      byCueKey: existing,
      alignedCount: Object.keys(existing).length,
      fromCache: true,
    };
  }

  const prompt = buildAlignmentPrompt(
    uncached.map((u) => u.cue),
    pairMeta
  );

  let raw = "";
  if (mode === "ollama") {
    raw = await callOllama(prompt, cfg, signal);
  } else if (mode === "openai") {
    raw = await callOpenAiCompatible(prompt, cfg, signal);
  } else {
    return { ok: true, mode: "heuristic", byCueKey: existing, alignedCount: Object.keys(existing).length };
  }

  const parsedByIdx = parseAlignmentResponse(raw, pairMeta.source);
  let newlyAligned = 0;
  for (const [idxStr, wordMap] of Object.entries(parsedByIdx)) {
    const entry = uncached[Number(idxStr)];
    if (entry && wordMap && Object.keys(wordMap).length > 0) {
      existing[entry.key] = wordMap;
      newlyAligned += 1;
    }
  }

  if (newlyAligned > 0) {
    saveCachedAlignments(mediaId, pairMeta.id, existing);
  }

  return {
    ok: true,
    mode,
    byCueKey: existing,
    newlyAligned,
    alignedCount: Object.keys(existing).length,
    fromCache: false,
  };
}

module.exports = {
  ALIGN_CACHE_DIR,
  getCueKey,
  getCacheFilePath,
  loadCachedAlignments,
  saveCachedAlignments,
  buildAlignmentPrompt,
  parseAlignmentResponse,
  alignCueBatch,
};
