#!/usr/bin/env node
"use strict";

/**
 * DeutschStream Automated Multi-Language Pack Generator & Validator
 *
 * Mode 1 (Open Wiktionary / Kaikki.org JSONL compiler — zero manual translation needed!):
 *   node desktop/tools/build-lang-pack.js \
 *     --kaikki ./kaikki.org-dictionary-English.jsonl \
 *     --source en --target es --limit 5000 \
 *     --out ~/.deutschstream/packs/en-es.json
 *
 * Mode 2 (Build & validate bundled high-frequency movie starter packs):
 *   node desktop/tools/build-lang-pack.js --build-starters
 */

const fs = require("fs");
const path = require("path");
const readline = require("readline");

const PACKS_DIR = path.resolve(__dirname, "..", "data", "packs");

const POS_NORMALIZE = {
  noun: "noun",
  verb: "verb",
  adj: "adj",
  adjective: "adj",
  adv: "adv",
  adverb: "adv",
  pron: "func",
  prep: "func",
  conj: "func",
  det: "func",
  article: "func",
};

function inferArticleFromTags(targetLang, tags, word) {
  const t = new Set((Array.isArray(tags) ? tags : []).map((x) => String(x).toLowerCase()));
  const lang = String(targetLang || "").toLowerCase();
  if (lang === "de") {
    if (t.has("masculine")) return "der";
    if (t.has("feminine")) return "die";
    if (t.has("neuter")) return "das";
    return "";
  }
  if (lang === "es") {
    if (t.has("masculine")) return "el";
    if (t.has("feminine")) return "la";
    return "";
  }
  if (lang === "it") {
    const w = String(word || "").toLowerCase();
    if (/^[aeiouàèéìòù]/.test(w)) return "l'";
    if (t.has("feminine")) return "la";
    if (t.has("masculine")) {
      if (/^(s[^aeiou]|z|gn|ps|pn|x|y)/.test(w)) return "lo";
      return "il";
    }
    return "";
  }
  return "";
}

/**
 * Streams a Kaikki.org Wiktionary JSONL dump and extracts a frequency/rank-sorted
 * multi-sense language pack for (sourceLang -> targetLang).
 */
async function compileKaikkiPack({ kaikkiPath, sourceLang, targetLang, limit = 5000, freqPath, outPath }) {
  if (!fs.existsSync(kaikkiPath)) {
    throw new Error(`Kaikki JSONL file not found: ${kaikkiPath}`);
  }

  // Optional OpenSubtitles / wordfreq frequency file (one word per line, most frequent first)
  const freqRank = new Map();
  if (freqPath && fs.existsSync(freqPath)) {
    const lines = fs.readFileSync(freqPath, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      const w = line.trim().split(/\s+/)[0];
      if (w && !freqRank.has(w.toLowerCase())) freqRank.set(w.toLowerCase(), idx + 1);
    });
  }

  const rl = readline.createInterface({
    input: fs.createReadStream(kaikkiPath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  const collected = new Map(); // sourceWord -> { entry, senseMap }
  let seenLines = 0;

  for await (const line of rl) {
    if (!line.trim()) continue;
    seenLines += 1;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (_) {
      continue;
    }

    const srcWord = String(obj.word || "").trim().toLowerCase();
    if (!srcWord || srcWord.includes(" ") || srcWord.length < 2) continue;
    const pos = POS_NORMALIZE[String(obj.pos || "").toLowerCase()] || "other";
    const translations = Array.isArray(obj.translations) ? obj.translations : [];
    const matching = translations.filter(
      (tr) => String(tr.code || "").toLowerCase() === targetLang && tr.word && !/\s/.test(tr.word.trim())
    );
    if (matching.length === 0) continue;

    const existing = collected.get(srcWord) || { senses: [] };
    for (const tr of matching) {
      const tgtWord = String(tr.word).trim();
      const article = inferArticleFromTags(targetLang, tr.tags, tgtWord);
      const gloss = String(tr.sense || "").slice(0, 48);
      if (!existing.senses.some((s) => s.target.toLowerCase() === tgtWord.toLowerCase())) {
        existing.senses.push({
          target: tgtWord,
          article,
          lemma: tgtWord.toLowerCase(),
          pos,
          gloss,
          hints: gloss
            .toLowerCase()
            .split(/[^a-zA-Z]+/)
            .filter((w) => w.length >= 4)
            .slice(0, 5),
        });
      }
    }
    collected.set(srcWord, existing);
  }

  // Sort by frequency rank (if provided) and keep top `limit`
  const sortedKeys = Array.from(collected.keys()).sort((a, b) => {
    const ra = freqRank.get(a) || 999999;
    const rb = freqRank.get(b) || 999999;
    return ra - rb || a.localeCompare(b);
  });

  const entries = {};
  sortedKeys.slice(0, limit).forEach((key, idx) => {
    const data = collected.get(key);
    const primary = data.senses[0];
    entries[key] = {
      target: primary.target,
      article: primary.article,
      lemma: primary.lemma,
      pos: primary.pos,
      rank: idx + 1,
      ...(data.senses.length > 1
        ? { senses: data.senses.slice(0, 3).map((s, i) => ({ ...s, default: i === 0 })) }
        : {}),
    };
  });

  const pack = {
    version: 1,
    pairId: `${sourceLang}->${targetLang}`,
    source: sourceLang,
    target: targetLang,
    generatedAt: new Date().toISOString(),
    generator: "kaikki-jsonl",
    entries,
    phrases: {},
    lemmaMap: {},
  };

  validatePack(pack);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(pack, null, 2), "utf8");
  console.log(`Compiled ${Object.keys(entries).length} entries from ${seenLines} Kaikki lines -> ${outPath}`);
  return pack;
}

function validatePack(pack) {
  if (!pack || typeof pack !== "object") throw new Error("Pack must be an object");
  if (!pack.pairId || !pack.source || !pack.target) throw new Error("Pack missing pairId/source/target");
  const dict = pack.entries || pack.sensesOverlay || {};
  const count = Object.keys(dict).length;
  if (count === 0) throw new Error(`Pack ${pack.pairId} has 0 entries`);
  for (const [k, v] of Object.entries(dict)) {
    if (!v || (!v.target && !Array.isArray(v.senses))) {
      throw new Error(`Invalid entry '${k}' in ${pack.pairId}`);
    }
  }
  return true;
}

// ============================================================================
// High-Frequency Movie Starter Packs (With Polysemy Senses + Phrases!)
// ============================================================================
function buildEnDeSensesOverlay() {
  return {
    version: 1,
    pairId: "en->de",
    source: "en",
    target: "de",
    description: "Context-aware polysemy senses & multi-word movie phrases layered over de_freq_1000.json",
    phrases: {
      "would like": { target: "möchte", lemma: "möchten", pos: "verb", rank: 25, gloss: "polite desire" },
      "river bank": { target: "Ufer", article: "das", lemma: "ufer", pos: "noun", rank: 60, gloss: "river shore" },
      "right now": { target: "gerade jetzt", lemma: "jetzt", pos: "adv", rank: 20, gloss: "immediately" },
      "of course": { target: "natürlich", lemma: "natürlich", pos: "adv", rank: 30, gloss: "certainly" },
      "at least": { target: "mindestens", lemma: "mindestens", pos: "adv", rank: 45, gloss: "minimum" },
      "good morning": { target: "guten Morgen", lemma: "morgen", pos: "other", rank: 15, gloss: "greeting" },
      "good night": { target: "gute Nacht", lemma: "nacht", pos: "other", rank: 18, gloss: "farewell" },
      "take care": { target: "pass auf", lemma: "aufpassen", pos: "verb", rank: 40, gloss: "be careful" },
      "looks like": { target: "sieht aus wie", lemma: "aussehen", pos: "verb", rank: 50, gloss: "resembles" },
      "make sure": { target: "sicherstellen", lemma: "sicherstellen", pos: "verb", rank: 55, gloss: "verify" },
      "for example": { target: "zum Beispiel", lemma: "beispiel", pos: "other", rank: 35, gloss: "e.g." },
    },
    sensesOverlay: {
      bank: {
        target: "Bank",
        article: "die",
        lemma: "bank",
        pos: "noun",
        rank: 95,
        senses: [
          {
            target: "Bank",
            article: "die",
            lemma: "bank",
            pos: "noun",
            gloss: "financial bank",
            hints: ["money", "account", "loan", "pay", "cash", "credit", "rob", "deposit", "dollar", "euro"],
            default: true,
          },
          {
            target: "Ufer",
            article: "das",
            lemma: "ufer",
            pos: "noun",
            gloss: "river bank",
            hints: ["river", "water", "stream", "lake", "boat", "swim", "shore", "muddy", "fish", "bridge"],
          },
        ],
      },
      like: {
        target: "wie",
        article: "",
        lemma: "wie",
        pos: "func",
        rank: 40,
        senses: [
          {
            target: "wie",
            article: "",
            lemma: "wie",
            pos: "func",
            gloss: "similar to / such as",
            prevHints: ["looks", "sounds", "feels", "acts", "just", "something", "nothing", "companies", "people"],
            nextHints: ["a", "an", "the", "this", "that", "me", "him", "her", "amazon", "google"],
            default: true,
          },
          {
            target: "mögen",
            article: "",
            lemma: "mögen",
            pos: "verb",
            gloss: "to enjoy / be fond of",
            prevHints: ["i", "you", "we", "they", "really", "always", "dont", "don't", "never"],
            hints: ["music", "food", "movie", "movies", "coffee", "tea", "book", "books", "chocolate"],
          },
        ],
      },
      right: {
        target: "richtig",
        article: "",
        lemma: "richtig",
        pos: "adj",
        rank: 55,
        senses: [
          {
            target: "richtig",
            article: "",
            lemma: "richtig",
            pos: "adj",
            gloss: "correct",
            prevHints: ["is", "are", "were", "be", "was", "totally", "absolutely", "the"],
            hints: ["answer", "wrong", "decision", "choice", "correct", "true"],
            default: true,
          },
          {
            target: "rechts",
            article: "",
            lemma: "rechts",
            pos: "adv",
            gloss: "direction (right)",
            prevHints: ["turn", "go", "to", "on", "your", "my"],
            hints: ["left", "turn", "hand", "side", "corner", "street", "road", "lane"],
          },
          {
            target: "Recht",
            article: "das",
            lemma: "recht",
            pos: "noun",
            gloss: "legal right",
            prevHints: ["every", "human", "legal", "your", "the"],
            hints: ["law", "court", "freedom", "vote", "speak", "silent", "lawyer"],
          },
        ],
      },
      watch: {
        target: "schauen",
        article: "",
        lemma: "schauen",
        pos: "verb",
        rank: 80,
        senses: [
          {
            target: "schauen",
            article: "",
            lemma: "schauen",
            pos: "verb",
            gloss: "to watch / look",
            prevHints: ["to", "we", "i", "you", "they", "let's", "must", "can"],
            hints: ["movie", "tv", "show", "video", "game", "out", "careful"],
            default: true,
          },
          {
            target: "Uhr",
            article: "die",
            lemma: "uhr",
            pos: "noun",
            gloss: "wristwatch",
            prevHints: ["my", "your", "his", "her", "a", "the", "gold", "new", "expensive"],
            hints: ["wrist", "time", "broken", "gold", "silver", "stopped", "battery"],
          },
        ],
      },
      light: {
        target: "Licht",
        article: "das",
        lemma: "licht",
        pos: "noun",
        rank: 85,
        senses: [
          {
            target: "Licht",
            article: "das",
            lemma: "licht",
            pos: "noun",
            gloss: "illumination",
            prevHints: ["the", "a", "bright", "dark", "sun", "turn"],
            hints: ["dark", "sun", "bright", "lamp", "room", "switch", "shadow"],
            default: true,
          },
          {
            target: "leicht",
            article: "",
            lemma: "leicht",
            pos: "adj",
            gloss: "not heavy",
            prevHints: ["very", "so", "too", "is", "feels"],
            hints: ["heavy", "weight", "bag", "box", "carry", "feather", "rain", "jacket"],
          },
        ],
      },
      left: {
        target: "links",
        article: "",
        lemma: "links",
        pos: "adv",
        rank: 90,
        senses: [
          {
            target: "links",
            article: "",
            lemma: "links",
            pos: "adv",
            gloss: "direction (left)",
            prevHints: ["turn", "to", "on", "your", "my"],
            hints: ["right", "turn", "hand", "side", "corner", "street"],
            default: true,
          },
          {
            target: "verlassen",
            article: "",
            lemma: "verlassen",
            pos: "verb",
            gloss: "departed",
            prevHints: ["he", "she", "they", "we", "i", "already", "just"],
            hints: ["home", "room", "city", "house", "building", "town", "early", "yesterday"],
          },
        ],
      },
      cold: {
        target: "kalt",
        article: "",
        lemma: "kalt",
        pos: "adj",
        rank: 92,
        senses: [
          {
            target: "kalt",
            article: "",
            lemma: "kalt",
            pos: "adj",
            gloss: "low temperature",
            hints: ["water", "weather", "winter", "snow", "wind", "ice", "outside", "night"],
            default: true,
          },
          {
            target: "Erkältung",
            article: "die",
            lemma: "erkältung",
            pos: "noun",
            gloss: "common cold (illness)",
            prevHints: ["a", "bad", "terrible"],
            hints: ["caught", "sick", "fever", "cough", "doctor", "medicine", "have"],
          },
        ],
      },
    },
  };
}

// Helper to convert compact tuple list -> validated structured pack
// Tuple: [source, target, article, pos, rank, inflections?]
function tuplesToEntries(tuples) {
  const entries = {};
  const lemmaMap = {};
  for (const row of tuples) {
    const [src, target, article, pos, rank, inflections] = row;
    const lemma = target.toLowerCase();
    entries[src] = { target, article: article || "", lemma, pos: pos || "noun", rank: rank || 100 };
    if (Array.isArray(inflections)) {
      for (const inf of inflections) lemmaMap[inf] = src;
    }
  }
  return { entries, lemmaMap };
}

function buildEnEsPack() {
  const { entries, lemmaMap } = tuplesToEntries([
    // High-frequency conversational nouns (movies & TV)
    ["time", "tiempo", "el", "noun", 10, ["times"]],
    ["day", "día", "el", "noun", 12, ["days"]],
    ["night", "noche", "la", "noun", 14, ["nights"]],
    ["morning", "mañana", "la", "noun", 16, ["mornings"]],
    ["year", "año", "el", "noun", 18, ["years"]],
    ["life", "vida", "la", "noun", 20, ["lives"]],
    ["world", "mundo", "el", "noun", 22],
    ["house", "casa", "la", "noun", 24, ["houses"]],
    ["home", "hogar", "el", "noun", 25],
    ["room", "habitación", "la", "noun", 27, ["rooms"]],
    ["door", "puerta", "la", "noun", 28, ["doors"]],
    ["window", "ventana", "la", "noun", 30, ["windows"]],
    ["book", "libro", "el", "noun", 32, ["books"]],
    ["decision", "decisión", "la", "noun", 34, ["decisions"]],
    ["water", "agua", "el", "noun", 35],
    ["sun", "sol", "el", "noun", 36],
    ["moon", "luna", "la", "noun", 37],
    ["sky", "cielo", "el", "noun", 38],
    ["rain", "lluvia", "la", "noun", 39],
    ["fire", "fuego", "el", "noun", 40],
    ["city", "ciudad", "la", "noun", 42, ["cities"]],
    ["street", "calle", "la", "noun", 44, ["streets"]],
    ["road", "camino", "el", "noun", 46, ["roads"]],
    ["car", "coche", "el", "noun", 48, ["cars"]],
    ["train", "tren", "el", "noun", 50, ["trains"]],
    ["friend", "amigo", "el", "noun", 52, ["friends"]],
    ["family", "familia", "la", "noun", 54, ["families"]],
    ["mother", "madre", "la", "noun", 56],
    ["father", "padre", "el", "noun", 57],
    ["brother", "hermano", "el", "noun", 58, ["brothers"]],
    ["sister", "hermana", "la", "noun", 59, ["sisters"]],
    ["child", "niño", "el", "noun", 60, ["children", "kid", "kids"]],
    ["man", "hombre", "el", "noun", 62, ["men"]],
    ["woman", "mujer", "la", "noun", 63, ["women"]],
    ["person", "persona", "la", "noun", 64, ["people"]],
    ["name", "nombre", "el", "noun", 66, ["names"]],
    ["word", "palabra", "la", "noun", 68, ["words"]],
    ["language", "idioma", "el", "noun", 70, ["languages"]],
    ["story", "historia", "la", "noun", 72, ["stories"]],
    ["truth", "verdad", "la", "noun", 74],
    ["secret", "secreto", "el", "noun", 76, ["secrets"]],
    ["problem", "problema", "el", "noun", 78, ["problems"]],
    ["question", "pregunta", "la", "noun", 80, ["questions"]],
    ["answer", "respuesta", "la", "noun", 82, ["answers"]],
    ["idea", "idea", "la", "noun", 84, ["ideas"]],
    ["plan", "plan", "el", "noun", 86, ["plans"]],
    ["work", "trabajo", "el", "noun", 88],
    ["money", "dinero", "el", "noun", 90],
    ["food", "comida", "la", "noun", 92],
    ["coffee", "café", "el", "noun", 94],
    ["bread", "pan", "el", "noun", 95],
    ["table", "mesa", "la", "noun", 96, ["tables"]],
    ["chair", "silla", "la", "noun", 98, ["chairs"]],
    ["hand", "mano", "la", "noun", 100, ["hands"]],
    ["eye", "ojo", "el", "noun", 102, ["eyes"]],
    ["heart", "corazón", "el", "noun", 104],
    ["head", "cabeza", "la", "noun", 106],
    ["voice", "voz", "la", "noun", 108, ["voices"]],
    ["music", "música", "la", "noun", 110],
    ["movie", "película", "la", "noun", 112, ["movies", "film", "films"]],
    ["school", "escuela", "la", "noun", 114],
    ["forest", "bosque", "el", "noun", 116],
    ["river", "río", "el", "noun", 118, ["rivers"]],
    ["sea", "mar", "el", "noun", 120],
    ["mountain", "montaña", "la", "noun", 122, ["mountains"]],
    ["dream", "sueño", "el", "noun", 124, ["dreams"]],
    ["fear", "miedo", "el", "noun", 126],
    ["hope", "esperanza", "la", "noun", 128],
    ["love", "amor", "el", "noun", 130],
    ["peace", "paz", "la", "noun", 132],
    ["war", "guerra", "la", "noun", 134],
    ["power", "poder", "el", "noun", 136],
    ["future", "futuro", "el", "noun", 138],
    ["past", "pasado", "el", "noun", 140],
    ["moment", "momento", "el", "noun", 142, ["moments"]],
    ["place", "lugar", "el", "noun", 144, ["places"]],
    ["way", "manera", "la", "noun", 146],
    ["thing", "cosa", "la", "noun", 148, ["things"]],
    // Adjectives & adverbs
    ["important", "importante", "", "adj", 26],
    ["new", "nuevo", "", "adj", 29],
    ["old", "viejo", "", "adj", 33],
    ["good", "bueno", "", "adj", 35],
    ["bad", "malo", "", "adj", 41],
    ["big", "grande", "", "adj", 43, ["large"]],
    ["small", "pequeño", "", "adj", 45, ["little"]],
    ["quiet", "tranquilo", "", "adj", 47, ["calm"]],
    ["fast", "rápido", "", "adj", 49, ["quick"]],
    ["slow", "lento", "", "adj", 51],
    ["happy", "feliz", "", "adj", 53],
    ["sad", "triste", "", "adj", 55],
    ["beautiful", "hermoso", "", "adj", 61],
    ["difficult", "difícil", "", "adj", 65, ["hard"]],
    ["easy", "fácil", "", "adj", 67],
    ["strong", "fuerte", "", "adj", 69],
    ["dark", "oscuro", "", "adj", 71],
    ["bright", "brillante", "", "adj", 73],
    ["free", "libre", "", "adj", 75],
    ["alone", "solo", "", "adj", 77],
    ["together", "juntos", "", "adv", 31],
    ["today", "hoy", "", "adv", 15],
    ["tomorrow", "mañana", "", "adv", 17],
    ["yesterday", "ayer", "", "adv", 19],
    ["always", "siempre", "", "adv", 21],
    ["never", "nunca", "", "adv", 23],
    ["now", "ahora", "", "adv", 40],
    ["here", "aquí", "", "adv", 44],
    ["there", "allí", "", "adv", 46],
    ["maybe", "quizás", "", "adv", 58, ["perhaps"]],
    ["really", "realmente", "", "adv", 62],
    // Core verbs
    ["learn", "aprender", "", "verb", 38, ["learning", "learned"]],
    ["speak", "hablar", "", "verb", 42, ["talk", "speaking", "spoke"]],
    ["listen", "escuchar", "", "verb", 46, ["listening", "listened"]],
    ["know", "saber", "", "verb", 48, ["knew", "known"]],
    ["think", "pensar", "", "verb", 50, ["thinking", "thought"]],
    ["make", "hacer", "", "verb", 52, ["making", "made"]],
    ["see", "ver", "", "verb", 54, ["seeing", "saw"]],
    ["find", "encontrar", "", "verb", 56, ["found"]],
    ["understand", "entender", "", "verb", 58, ["understood"]],
    ["remember", "recordar", "", "verb", 60, ["remembered"]],
    ["forget", "olvidar", "", "verb", 62, ["forgot"]],
    ["open", "abrir", "", "verb", 64, ["opened"]],
    ["close", "cerrar", "", "verb", 66, ["closed"]],
    ["wait", "esperar", "", "verb", 68, ["waiting", "waited"]],
    ["come", "venir", "", "verb", 70, ["came", "coming"]],
    ["go", "ir", "", "verb", 72, ["going", "went"]],
    ["live", "vivir", "", "verb", 74, ["living", "lived"]],
    ["eat", "comer", "", "verb", 76, ["eating", "ate"]],
    ["drink", "beber", "", "verb", 78, ["drinking", "drank"]],
    ["read", "leer", "", "verb", 80, ["reading"]],
    ["write", "escribir", "", "verb", 82, ["writing", "wrote"]],
    ["help", "ayudar", "", "verb", 84, ["helping", "helped"]],
    ["shine", "brillar", "", "verb", 86, ["shines", "shining"]],
    // Polysemous entries with full WSD senses
    ["bank", "banco", "el", "noun", 95],
    ["like", "como", "", "func", 50],
    ["right", "correcto", "", "adj", 55],
    ["watch", "mirar", "", "verb", 75],
    ["light", "luz", "la", "noun", 78],
    ["every", "cada", "", "func", 160],
    ["and", "y", "", "func", 220],
    ["but", "pero", "", "func", 210],
    ["because", "porque", "", "func", 180],
  ]);

  // Attach polysemy senses directly!
  entries.bank.senses = [
    { target: "banco", article: "el", lemma: "banco", pos: "noun", gloss: "financial bank", hints: ["money", "account", "loan", "pay", "cash"], default: true },
    { target: "orilla", article: "la", lemma: "orilla", pos: "noun", gloss: "river bank", hints: ["river", "water", "boat", "shore", "swim", "lake"] },
  ];
  entries.like.senses = [
    { target: "como", article: "", lemma: "como", pos: "func", gloss: "similar to", prevHints: ["looks", "sounds", "feels", "just"], nextHints: ["a", "the", "this", "me"], default: true },
    { target: "gustar", article: "", lemma: "gustar", pos: "verb", gloss: "to enjoy", prevHints: ["i", "you", "we", "they", "really"], hints: ["music", "food", "movie", "coffee", "book"] },
  ];
  entries.right.senses = [
    { target: "correcto", article: "", lemma: "correcto", pos: "adj", gloss: "correct", hints: ["answer", "wrong", "decision", "true"], default: true },
    { target: "derecha", article: "la", lemma: "derecha", pos: "adv", gloss: "direction (right)", prevHints: ["turn", "to", "on"], hints: ["left", "hand", "side", "street"] },
  ];
  entries.watch.senses = [
    { target: "mirar", article: "", lemma: "mirar", pos: "verb", gloss: "to watch", hints: ["movie", "tv", "show", "video"], default: true },
    { target: "reloj", article: "el", lemma: "reloj", pos: "noun", gloss: "wristwatch", prevHints: ["my", "your", "a", "the", "gold"], hints: ["time", "wrist", "broken"] },
  ];
  entries.light.senses = [
    { target: "luz", article: "la", lemma: "luz", pos: "noun", gloss: "illumination", hints: ["dark", "sun", "lamp", "room"], default: true },
    { target: "ligero", article: "", lemma: "ligero", pos: "adj", gloss: "not heavy", hints: ["heavy", "weight", "bag", "carry"] },
  ];

  return {
    version: 1,
    pairId: "en->es",
    source: "en",
    target: "es",
    entries,
    phrases: {
      "would like": { target: "gustaría", lemma: "gustar", pos: "verb", rank: 25, gloss: "polite desire" },
      "river bank": { target: "orilla", article: "la", lemma: "orilla", pos: "noun", rank: 55, gloss: "river shore" },
      "right now": { target: "ahora mismo", lemma: "ahora", pos: "adv", rank: 20, gloss: "immediately" },
      "of course": { target: "por supuesto", lemma: "supuesto", pos: "adv", rank: 28, gloss: "certainly" },
      "good morning": { target: "buenos días", lemma: "día", pos: "other", rank: 15, gloss: "greeting" },
      "good night": { target: "buenas noches", lemma: "noche", pos: "other", rank: 18, gloss: "farewell" },
    },
    lemmaMap,
  };
}

function buildEnItPack() {
  const { entries, lemmaMap } = tuplesToEntries([
    ["time", "tempo", "il", "noun", 10, ["times"]],
    ["day", "giorno", "il", "noun", 12, ["days"]],
    ["night", "notte", "la", "noun", 14, ["nights"]],
    ["morning", "mattina", "la", "noun", 16, ["mornings"]],
    ["year", "anno", "l'", "noun", 18, ["years"]],
    ["life", "vita", "la", "noun", 20, ["lives"]],
    ["world", "mondo", "il", "noun", 22],
    ["house", "casa", "la", "noun", 24, ["houses", "home"]],
    ["room", "stanza", "la", "noun", 27, ["rooms"]],
    ["door", "porta", "la", "noun", 28, ["doors"]],
    ["window", "finestra", "la", "noun", 30, ["windows"]],
    ["book", "libro", "il", "noun", 32, ["books"]],
    ["decision", "decisione", "la", "noun", 34, ["decisions"]],
    ["water", "acqua", "l'", "noun", 35],
    ["sun", "sole", "il", "noun", 36],
    ["moon", "luna", "la", "noun", 37],
    ["sky", "cielo", "il", "noun", 38],
    ["rain", "pioggia", "la", "noun", 39],
    ["fire", "fuoco", "il", "noun", 40],
    ["city", "città", "la", "noun", 42, ["cities"]],
    ["street", "strada", "la", "noun", 44, ["streets", "road"]],
    ["car", "macchina", "la", "noun", 48, ["cars"]],
    ["train", "treno", "il", "noun", 50, ["trains"]],
    ["friend", "amico", "l'", "noun", 52, ["friends"]],
    ["family", "famiglia", "la", "noun", 54],
    ["mother", "madre", "la", "noun", 56],
    ["father", "padre", "il", "noun", 57],
    ["brother", "fratello", "il", "noun", 58, ["brothers"]],
    ["sister", "sorella", "la", "noun", 59, ["sisters"]],
    ["child", "bambino", "il", "noun", 60, ["children", "kid"]],
    ["man", "uomo", "l'", "noun", 62, ["men"]],
    ["woman", "donna", "la", "noun", 63, ["women"]],
    ["person", "persona", "la", "noun", 64, ["people"]],
    ["name", "nome", "il", "noun", 66, ["names"]],
    ["word", "parola", "la", "noun", 68, ["words"]],
    ["language", "lingua", "la", "noun", 70, ["languages"]],
    ["story", "storia", "la", "noun", 72, ["stories"]],
    ["truth", "verità", "la", "noun", 74],
    ["secret", "segreto", "il", "noun", 76, ["secrets"]],
    ["problem", "problema", "il", "noun", 78, ["problems"]],
    ["question", "domanda", "la", "noun", 80, ["questions"]],
    ["answer", "risposta", "la", "noun", 82, ["answers"]],
    ["idea", "idea", "l'", "noun", 84, ["ideas"]],
    ["work", "lavoro", "il", "noun", 88],
    ["money", "soldi", "i", "noun", 90],
    ["food", "cibo", "il", "noun", 92],
    ["coffee", "caffè", "il", "noun", 94],
    ["bread", "pane", "il", "noun", 95],
    ["table", "tavolo", "il", "noun", 96],
    ["hand", "mano", "la", "noun", 100, ["hands"]],
    ["eye", "occhio", "l'", "noun", 102, ["eyes"]],
    ["heart", "cuore", "il", "noun", 104],
    ["voice", "voce", "la", "noun", 108],
    ["music", "musica", "la", "noun", 110],
    ["movie", "film", "il", "noun", 112, ["movies"]],
    ["school", "scuola", "la", "noun", 114],
    ["forest", "foresta", "la", "noun", 116],
    ["river", "fiume", "il", "noun", 118, ["rivers"]],
    ["sea", "mare", "il", "noun", 120],
    ["dream", "sogno", "il", "noun", 124, ["dreams"]],
    ["fear", "paura", "la", "noun", 126],
    ["hope", "speranza", "la", "noun", 128],
    ["love", "amore", "l'", "noun", 130],
    ["peace", "pace", "la", "noun", 132],
    ["future", "futuro", "il", "noun", 138],
    ["moment", "momento", "il", "noun", 142],
    ["place", "posto", "il", "noun", 144],
    ["thing", "cosa", "la", "noun", 148, ["things"]],
    // Adjectives & adverbs
    ["important", "importante", "", "adj", 26],
    ["new", "nuovo", "", "adj", 29],
    ["old", "vecchio", "", "adj", 33],
    ["good", "buono", "", "adj", 35],
    ["bad", "cattivo", "", "adj", 41],
    ["big", "grande", "", "adj", 43, ["large"]],
    ["small", "piccolo", "", "adj", 45, ["little"]],
    ["quiet", "tranquillo", "", "adj", 47, ["calm"]],
    ["fast", "veloce", "", "adj", 49, ["quick"]],
    ["slow", "lento", "", "adj", 51],
    ["happy", "felice", "", "adj", 53],
    ["sad", "triste", "", "adj", 55],
    ["beautiful", "bello", "", "adj", 61],
    ["difficult", "difficile", "", "adj", 65],
    ["easy", "facile", "", "adj", 67],
    ["strong", "forte", "", "adj", 69],
    ["dark", "scuro", "", "adj", 71],
    ["free", "libero", "", "adj", 75],
    ["alone", "solo", "", "adj", 77],
    ["together", "insieme", "", "adv", 31],
    ["today", "oggi", "", "adv", 15],
    ["tomorrow", "domani", "", "adv", 17],
    ["yesterday", "ieri", "", "adv", 19],
    ["always", "sempre", "", "adv", 21],
    ["never", "mai", "", "adv", 23],
    ["now", "adesso", "", "adv", 40],
    ["here", "qui", "", "adv", 44],
    ["maybe", "forse", "", "adv", 58],
    // Verbs
    ["learn", "imparare", "", "verb", 38, ["learning", "learned"]],
    ["speak", "parlare", "", "verb", 42, ["talk", "speaking"]],
    ["listen", "ascoltare", "", "verb", 46, ["listening"]],
    ["know", "sapere", "", "verb", 48, ["knew"]],
    ["think", "pensare", "", "verb", 50, ["thinking"]],
    ["make", "fare", "", "verb", 52, ["making", "made"]],
    ["see", "vedere", "", "verb", 54, ["seeing", "saw"]],
    ["find", "trovare", "", "verb", 56, ["found"]],
    ["understand", "capire", "", "verb", 58, ["understood"]],
    ["remember", "ricordare", "", "verb", 60],
    ["open", "aprire", "", "verb", 64],
    ["wait", "aspettare", "", "verb", 68],
    ["live", "vivere", "", "verb", 74],
    ["eat", "mangiare", "", "verb", 76],
    ["drink", "bere", "", "verb", 78],
    ["read", "leggere", "", "verb", 80],
    ["write", "scrivere", "", "verb", 82],
    ["help", "aiutare", "", "verb", 84],
    ["shine", "splendere", "", "verb", 86, ["shines"]],
    // Polysemous
    ["bank", "banca", "la", "noun", 95],
    ["like", "come", "", "func", 50],
    ["right", "giusto", "", "adj", 55],
    ["watch", "guardare", "", "verb", 75],
    ["light", "luce", "la", "noun", 78],
    ["every", "ogni", "", "func", 160],
    ["and", "e", "", "func", 220],
    ["but", "ma", "", "func", 210],
  ]);

  entries.bank.senses = [
    { target: "banca", article: "la", lemma: "banca", pos: "noun", gloss: "financial bank", hints: ["money", "account", "loan", "pay"], default: true },
    { target: "riva", article: "la", lemma: "riva", pos: "noun", gloss: "river bank", hints: ["river", "water", "boat", "shore", "lake"] },
  ];
  entries.like.senses = [
    { target: "come", article: "", lemma: "come", pos: "func", gloss: "similar to", prevHints: ["looks", "sounds", "feels", "just"], nextHints: ["a", "the", "this", "me"], default: true },
    { target: "piacere", article: "", lemma: "piacere", pos: "verb", gloss: "to enjoy", prevHints: ["i", "you", "we", "they"], hints: ["music", "food", "movie", "coffee", "book"] },
  ];
  entries.right.senses = [
    { target: "giusto", article: "", lemma: "giusto", pos: "adj", gloss: "correct", hints: ["answer", "wrong", "decision", "true"], default: true },
    { target: "destra", article: "la", lemma: "destra", pos: "adv", gloss: "direction (right)", prevHints: ["turn", "to", "on"], hints: ["left", "hand", "side", "street"] },
  ];
  entries.watch.senses = [
    { target: "guardare", article: "", lemma: "guardare", pos: "verb", gloss: "to watch", hints: ["movie", "tv", "show", "video"], default: true },
    { target: "orologio", article: "l'", lemma: "orologio", pos: "noun", gloss: "wristwatch", prevHints: ["my", "your", "a", "the"], hints: ["time", "wrist", "broken"] },
  ];

  return {
    version: 1,
    pairId: "en->it",
    source: "en",
    target: "it",
    entries,
    phrases: {
      "would like": { target: "vorrei", lemma: "volere", pos: "verb", rank: 25, gloss: "polite desire" },
      "river bank": { target: "riva", article: "la", lemma: "riva", pos: "noun", rank: 55, gloss: "river shore" },
      "right now": { target: "proprio adesso", lemma: "adesso", pos: "adv", rank: 20, gloss: "immediately" },
      "of course": { target: "certo", lemma: "certo", pos: "adv", rank: 28, gloss: "certainly" },
      "good morning": { target: "buongiorno", lemma: "buongiorno", pos: "other", rank: 15, gloss: "greeting" },
      "good night": { target: "buonanotte", lemma: "buonanotte", pos: "other", rank: 18, gloss: "farewell" },
    },
    lemmaMap,
  };
}

function buildUrDePack() {
  const { entries, lemmaMap } = tuplesToEntries([
    ["فیصلہ", "Entscheidung", "die", "noun", 15, ["faisla"]],
    ["گھر", "Haus", "das", "noun", 12, ["ghar"]],
    ["کتاب", "Buch", "das", "noun", 14, ["kitab", "کتابیں"]],
    ["وقت", "Zeit", "die", "noun", 10, ["waqt"]],
    ["پانی", "Wasser", "das", "noun", 16, ["pani"]],
    ["دوست", "Freund", "der", "noun", 18, ["dost", "دوستوں"]],
    ["شہر", "Stadt", "die", "noun", 20, ["shehar"]],
    ["زندگی", "Leben", "das", "noun", 22, ["zindagi"]],
    ["دنیا", "Welt", "die", "noun", 24, ["dunya"]],
    ["صبح", "Morgen", "der", "noun", 26, ["subah"]],
    ["رات", "Nacht", "die", "noun", 28, ["raat"]],
    ["دن", "Tag", "der", "noun", 30, ["din"]],
    ["سال", "Jahr", "das", "noun", 32, ["saal"]],
    ["سورج", "Sonne", "die", "noun", 34, ["suraj"]],
    ["چاند", "Mond", "der", "noun", 35, ["chaand"]],
    ["بارش", "Regen", "der", "noun", 36, ["barish"]],
    ["راستہ", "Weg", "der", "noun", 38, ["rasta"]],
    ["دروازہ", "Tür", "die", "noun", 40, ["darwaza"]],
    ["کھڑکی", "Fenster", "das", "noun", 42, ["khirki"]],
    ["خاندان", "Familie", "die", "noun", 44, ["khandan"]],
    ["ماں", "Mutter", "die", "noun", 46, ["maa"]],
    ["باپ", "Vater", "der", "noun", 47, ["baap"]],
    ["بھائی", "Bruder", "der", "noun", 48, ["bhai"]],
    ["بہن", "Schwester", "die", "noun", 49, ["behen"]],
    ["آدمی", "Mann", "der", "noun", 50, ["aadmi"]],
    ["عورت", "Frau", "die", "noun", 51, ["aurat"]],
    ["بچہ", "Kind", "das", "noun", 52, ["bacha", "بچے"]],
    ["زبان", "Sprache", "die", "noun", 54, ["zuban"]],
    ["سچ", "Wahrheit", "die", "noun", 56, ["sach"]],
    ["سوال", "Frage", "die", "noun", 58, ["sawal"]],
    ["جواب", "Antwort", "die", "noun", 60, ["jawab"]],
    ["کام", "Arbeit", "die", "noun", 62, ["kaam"]],
    ["پیسہ", "Geld", "das", "noun", 64, ["paisa", "پیسے"]],
    ["کھانا", "Essen", "das", "noun", 66, ["khana"]],
    ["دل", "Herz", "das", "noun", 68, ["dil"]],
    ["آواز", "Stimme", "die", "noun", 70, ["awaz"]],
    ["خواب", "Traum", "der", "noun", 72, ["khwab"]],
    ["امید", "Hoffnung", "die", "noun", 74, ["umeed"]],
    ["محبت", "Liebe", "die", "noun", 76, ["mohabbat"]],
    ["خوف", "Angst", "die", "noun", 78, ["khauf"]],
    ["مسئلہ", "Problem", "das", "noun", 80, ["masla"]],
    ["کہانی", "Geschichte", "die", "noun", 82, ["kahani"]],
    ["جنگل", "Wald", "der", "noun", 84, ["jangal"]],
    ["دریا", "Fluss", "der", "noun", 86, ["darya"]],
    // Adjectives, adverbs & verbs
    ["اہم", "wichtig", "", "adj", 19, ["aham"]],
    ["نیا", "neu", "", "adj", 25, ["naya", "نئی", "نئے"]],
    ["پرانا", "alt", "", "adj", 27, ["purana"]],
    ["اچھا", "gut", "", "adj", 29, ["acha", "اچھی"]],
    ["برا", "schlecht", "", "adj", 31, ["bura"]],
    ["بڑا", "groß", "", "adj", 33, ["bara", "بڑی"]],
    ["چھوٹا", "klein", "", "adj", 35, ["chota"]],
    ["مشکل", "schwierig", "", "adj", 37, ["mushkil"]],
    ["آسان", "einfach", "", "adj", 39, ["aasan"]],
    ["خاموش", "ruhig", "", "adj", 41, ["khamosh"]],
    ["خوش", "glücklich", "", "adj", 43, ["khush"]],
    ["آج", "heute", "", "adv", 11, ["aaj"]],
    ["کل", "morgen", "", "adv", 13, ["kal"]],
    ["ہمیشہ", "immer", "", "adv", 21, ["hamesha"]],
    ["کبھی", "jemals", "", "adv", 23, ["kabhi"]],
    ["ساتھ", "zusammen", "", "adv", 36, ["saath"]],
    ["سیکھنا", "lernen", "", "verb", 45, ["seekhna", "سیکھ"]],
    ["سمجھنا", "verstehen", "", "verb", 55, ["samajhna"]],
    ["بولنا", "sprechen", "", "verb", 57, ["bolna"]],
    ["دیکھنا", "sehen", "", "verb", 59, ["dekhna"]],
    ["جاننا", "wissen", "", "verb", 61, ["janna"]],
    ["سوچنا", "denken", "", "verb", 63, ["sochna"]],
  ]);

  // Classic Urdu/Hindi polysemy: کل (kal) = yesterday (past) OR tomorrow (future)!
  entries["کل"].senses = [
    {
      target: "morgen",
      article: "",
      lemma: "morgen",
      pos: "adv",
      gloss: "tomorrow (future)",
      hints: ["گا", "گی", "گے", "آؤں", "جائیں", "ہوگا", "کریں", "hoga", "jayenge"],
      default: true,
    },
    {
      target: "gestern",
      article: "",
      lemma: "gestern",
      pos: "adv",
      gloss: "yesterday (past)",
      hints: ["تھا", "تھی", "تھے", "گیا", "آیا", "کیا", "ہوا", "tha", "gaya", "hua"],
    },
  ];

  return {
    version: 1,
    pairId: "ur->de",
    source: "ur",
    target: "de",
    entries,
    phrases: {},
    lemmaMap,
  };
}

function buildHiDePack() {
  const { entries, lemmaMap } = tuplesToEntries([
    ["फैसला", "Entscheidung", "die", "noun", 15, ["निर्णय"]],
    ["घर", "Haus", "das", "noun", 12],
    ["किताब", "Buch", "das", "noun", 14, ["पुस्तक", "किताबें"]],
    ["समय", "Zeit", "die", "noun", 10, ["वक़्त", "वक्त"]],
    ["पानी", "Wasser", "das", "noun", 16, ["जल"]],
    ["दोस्त", "Freund", "der", "noun", 18, ["मित्र", "दोस्तों"]],
    ["शहर", "Stadt", "die", "noun", 20, ["नगर"]],
    ["ज़िंदगी", "Leben", "das", "noun", 22, ["जीवन", "जिंदगी"]],
    ["दुनिया", "Welt", "die", "noun", 24, ["संसार"]],
    ["सुबह", "Morgen", "der", "noun", 26],
    ["रात", "Nacht", "die", "noun", 28],
    ["दिन", "Tag", "der", "noun", 30],
    ["साल", "Jahr", "das", "noun", 32, ["वर्ष"]],
    ["सूरज", "Sonne", "die", "noun", 34, ["सूर्य"]],
    ["चाँद", "Mond", "der", "noun", 35, ["चांद"]],
    ["बारिश", "Regen", "der", "noun", 36, ["वर्षा"]],
    ["रास्ता", "Weg", "der", "noun", 38],
    ["दरवाज़ा", "Tür", "die", "noun", 40, ["दरवाजा"]],
    ["खिड़की", "Fenster", "das", "noun", 42],
    ["परिवार", "Familie", "die", "noun", 44],
    ["माँ", "Mutter", "die", "noun", 46, ["मां"]],
    ["पिता", "Vater", "der", "noun", 47, ["बाप"]],
    ["भाई", "Bruder", "der", "noun", 48],
    ["बहन", "Schwester", "die", "noun", 49],
    ["आदमी", "Mann", "der", "noun", 50],
    ["औरत", "Frau", "die", "noun", 51, ["महिला"]],
    ["बच्चा", "Kind", "das", "noun", 52, ["बच्चे"]],
    ["भाषा", "Sprache", "die", "noun", 54],
    ["सच", "Wahrheit", "die", "noun", 56, ["सत्य"]],
    ["सवाल", "Frage", "die", "noun", 58, ["प्रश्न"]],
    ["जवाब", "Antwort", "die", "noun", 60, ["उत्तर"]],
    ["काम", "Arbeit", "die", "noun", 62],
    ["पैसा", "Geld", "das", "noun", 64, ["पैसे"]],
    ["खाना", "Essen", "das", "noun", 66],
    ["दिल", "Herz", "das", "noun", 68],
    ["आवाज़", "Stimme", "die", "noun", 70, ["आवाज"]],
    ["सपना", "Traum", "der", "noun", 72, ["ख्वाब"]],
    ["उम्मीद", "Hoffnung", "die", "noun", 74, ["आशा"]],
    ["प्यार", "Liebe", "die", "noun", 76, ["प्रेम"]],
    ["डर", "Angst", "die", "noun", 78],
    ["समस्या", "Problem", "das", "noun", 80],
    ["कहानी", "Geschichte", "die", "noun", 82],
    ["जंगल", "Wald", "der", "noun", 84],
    ["नदी", "Fluss", "der", "noun", 86],
    // Adjectives, adverbs & verbs
    ["महत्वपूर्ण", "wichtig", "", "adj", 19, ["ज़रूरी", "जरूरी", "अहम"]],
    ["नया", "neu", "", "adj", 25, ["नई", "नए"]],
    ["पुराना", "alt", "", "adj", 27, ["पुरानी"]],
    ["अच्छा", "gut", "", "adj", 29, ["अच्छी"]],
    ["बुरा", "schlecht", "", "adj", 31],
    ["बड़ा", "groß", "", "adj", 33, ["बड़ी"]],
    ["छोटा", "klein", "", "adj", 35, ["छोटी"]],
    ["मुश्किल", "schwierig", "", "adj", 37, ["कठिन"]],
    ["आसान", "einfach", "", "adj", 39, ["सरल"]],
    ["शांत", "ruhig", "", "adj", 41],
    ["खुश", "glücklich", "", "adj", 43],
    ["आज", "heute", "", "adv", 11],
    ["कल", "morgen", "", "adv", 13],
    ["हमेशा", "immer", "", "adv", 21],
    ["साथ", "zusammen", "", "adv", 36],
    ["सीखना", "lernen", "", "verb", 45, ["सीख"]],
    ["समझना", "verstehen", "", "verb", 55],
    ["बोलना", "sprechen", "", "verb", 57],
    ["देखना", "sehen", "", "verb", 59],
    ["जानना", "wissen", "", "verb", 61],
    ["सोचना", "denken", "", "verb", 63],
  ]);

  entries["कल"].senses = [
    {
      target: "morgen",
      article: "",
      lemma: "morgen",
      pos: "adv",
      gloss: "tomorrow (future)",
      hints: ["होगा", "करेंगे", "जाएंगे", "आएगा", "मिलेगा"],
      default: true,
    },
    {
      target: "gestern",
      article: "",
      lemma: "gestern",
      pos: "adv",
      gloss: "yesterday (past)",
      hints: ["था", "थी", "थे", "हुआ", "गया", "आया", "किया"],
    },
  ];

  return {
    version: 1,
    pairId: "hi->de",
    source: "hi",
    target: "de",
    entries,
    phrases: {},
    lemmaMap,
  };
}

function buildArDePack() {
  // Normalized Arabic keys (Alef bare ا, Teh Marbuta -> ه, no harakat) matching languageRegistry.normalizeSourceToken!
  const { entries, lemmaMap } = tuplesToEntries([
    ["قرار", "Entscheidung", "die", "noun", 15, ["قرارات"]],
    ["بيت", "Haus", "das", "noun", 12, ["منزل", "بيوت"]],
    ["كتاب", "Buch", "das", "noun", 14, ["كتب"]],
    ["وقت", "Zeit", "die", "noun", 10, ["اوقات"]],
    ["ماء", "Wasser", "das", "noun", 16, ["مياه"]],
    ["صديق", "Freund", "der", "noun", 18, ["اصدقاء"]],
    ["مدينه", "Stadt", "die", "noun", 20, ["مدن"]],
    ["حياه", "Leben", "das", "noun", 22],
    ["عالم", "Welt", "die", "noun", 24, ["دنيا"]],
    ["صباح", "Morgen", "der", "noun", 26],
    ["ليل", "Nacht", "die", "noun", 28, ["ليله"]],
    ["يوم", "Tag", "der", "noun", 30, ["ايام"]],
    ["سنه", "Jahr", "das", "noun", 32, ["عام", "سنوات"]],
    ["شمس", "Sonne", "die", "noun", 34],
    ["قمر", "Mond", "der", "noun", 35],
    ["مطر", "Regen", "der", "noun", 36],
    ["طريق", "Weg", "der", "noun", 38, ["شارع"]],
    ["باب", "Tür", "die", "noun", 40, ["ابواب"]],
    ["نافذه", "Fenster", "das", "noun", 42, ["شباك"]],
    ["عائله", "Familie", "die", "noun", 44, ["اسره"]],
    ["ام", "Mutter", "die", "noun", 46],
    ["اب", "Vater", "der", "noun", 47],
    ["اخ", "Bruder", "der", "noun", 48],
    ["اخت", "Schwester", "die", "noun", 49],
    ["رجل", "Mann", "der", "noun", 50, ["رجال"]],
    ["امراه", "Frau", "die", "noun", 51, ["نساء"]],
    ["طفل", "Kind", "das", "noun", 52, ["اطفال"]],
    ["لغه", "Sprache", "die", "noun", 54, ["لغات"]],
    ["حقيقه", "Wahrheit", "die", "noun", 56],
    ["سؤال", "Frage", "die", "noun", 58, ["اسئله"]],
    ["جواب", "Antwort", "die", "noun", 60, ["اجابه"]],
    ["عمل", "Arbeit", "die", "noun", 62, ["شغل"]],
    ["مال", "Geld", "das", "noun", 64, ["نقود", "فلوس"]],
    ["طعام", "Essen", "das", "noun", 66, ["اكل"]],
    ["قلب", "Herz", "das", "noun", 68],
    ["صوت", "Stimme", "die", "noun", 70],
    ["حلم", "Traum", "der", "noun", 72, ["احلام"]],
    ["امل", "Hoffnung", "die", "noun", 74],
    ["حب", "Liebe", "die", "noun", 76],
    ["خوف", "Angst", "die", "noun", 78],
    ["مشكله", "Problem", "das", "noun", 80],
    ["قصه", "Geschichte", "die", "noun", 82],
    ["غابه", "Wald", "der", "noun", 84],
    ["نهر", "Fluss", "der", "noun", 86],
    // Adjectives, adverbs & verbs
    ["مهم", "wichtig", "", "adj", 19, ["مهمه"]],
    ["جديد", "neu", "", "adj", 25, ["جديده"]],
    ["قديم", "alt", "", "adj", 27, ["قديمه"]],
    ["جيد", "gut", "", "adj", 29, ["جيده"]],
    ["سيء", "schlecht", "", "adj", 31],
    ["كبير", "groß", "", "adj", 33, ["كبيره"]],
    ["صغير", "klein", "", "adj", 35, ["صغيره"]],
    ["صعب", "schwierig", "", "adj", 37, ["صعبه"]],
    ["سهل", "einfach", "", "adj", 39, ["سهله"]],
    ["هادئ", "ruhig", "", "adj", 41, ["هادئه"]],
    ["سعيد", "glücklich", "", "adj", 43, ["سعيده"]],
    ["اليوم", "heute", "", "adv", 11],
    ["غدا", "morgen", "", "adv", 13],
    ["امس", "gestern", "", "adv", 14],
    ["دائما", "immer", "", "adv", 21],
    ["معا", "zusammen", "", "adv", 36],
    ["تعلم", "lernen", "", "verb", 45, ["نتعلم", "يتعلم"]],
    ["فهم", "verstehen", "", "verb", 55, ["افهم", "نفهم"]],
    ["تكلم", "sprechen", "", "verb", 57, ["يتكلم"]],
    ["فكر", "denken", "", "verb", 63, ["افكر"]],
  ]);

  return {
    version: 1,
    pairId: "ar->de",
    source: "ar",
    target: "de",
    entries,
    phrases: {},
    lemmaMap,
  };
}

function buildStarterPacks(outDir = PACKS_DIR) {
  fs.mkdirSync(outDir, { recursive: true });
  const packs = [
    ["en-de-senses.json", buildEnDeSensesOverlay()],
    ["en-es.json", buildEnEsPack()],
    ["en-it.json", buildEnItPack()],
    ["ur-de.json", buildUrDePack()],
    ["hi-de.json", buildHiDePack()],
    ["ar-de.json", buildArDePack()],
  ];

  for (const [filename, data] of packs) {
    validatePack(data);
    const dest = path.join(outDir, filename);
    fs.writeFileSync(dest, JSON.stringify(data, null, 2), "utf8");
    const count = Object.keys(data.entries || data.sensesOverlay || {}).length;
    console.log(`  Built & validated ${filename} (${count} entries)`);
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes("--build-starters")) {
    buildStarterPacks();
  } else if (args.includes("--kaikki")) {
    const getArg = (flag) => {
      const i = args.indexOf(flag);
      return i >= 0 ? args[i + 1] : "";
    };
    compileKaikkiPack({
      kaikkiPath: getArg("--kaikki"),
      sourceLang: getArg("--source") || "en",
      targetLang: getArg("--target") || "es",
      limit: Number(getArg("--limit")) || 5000,
      freqPath: getArg("--freq") || "",
      outPath: getArg("--out") || path.join(PACKS_DIR, `${getArg("--source") || "en"}-${getArg("--target") || "es"}.json`),
    }).catch((err) => {
      console.error(err);
      process.exit(1);
    });
  } else {
    console.log("Usage:\n  node build-lang-pack.js --build-starters\n  node build-lang-pack.js --kaikki <file.jsonl> --source en --target es --out <out.json>");
  }
}

module.exports = { compileKaikkiPack, buildStarterPacks, validatePack };
