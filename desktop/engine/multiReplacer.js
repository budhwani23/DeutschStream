(function (global) {
  "use strict";

  const Registry =
    (typeof module !== "undefined" && module.exports
      ? require("./languageRegistry")
      : global.DeutschStream && global.DeutschStream.LanguageRegistry) || {};

  // Unicode-aware word/non-word splitter supporting Latin, accents, Urdu/Arabic, and Devanagari!
  const UNICODE_TOKEN_RE = /([\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)?|[^\p{L}\p{M}]+)/gu;
  const IS_WORD_RE = /^[\p{L}\p{M}]/u;

  const POS_WEIGHT = {
    noun: 1.0,
    adj: 1.12,
    verb: 1.25,
    adv: 1.35,
    other: 1.5,
    func: 2.6,
  };

  function matchCase(sourceText, targetText, targetLang, pos) {
    if (!sourceText || !targetText) return targetText || "";
    const lang = String(targetLang || "de").toLowerCase();
    // German nouns are always capitalized regardless of source casing
    if (lang === "de" && pos === "noun") {
      return targetText.charAt(0).toUpperCase() + targetText.slice(1);
    }
    const isAllCaps =
      sourceText.length > 1 &&
      sourceText === sourceText.toUpperCase() &&
      sourceText !== sourceText.toLowerCase();
    if (isAllCaps) return targetText.toUpperCase();

    const firstChar = sourceText.charAt(0);
    const isCap = firstChar === firstChar.toUpperCase() && firstChar !== firstChar.toLowerCase();
    if (isCap) return targetText.charAt(0).toUpperCase() + targetText.slice(1);
    return targetText;
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /**
   * Language-Agnostic, Unicode + BiDi + Context-Aware Immersion Replacer Engine.
   *
   * 3-Tier Word-Sense Disambiguation (WSD) Priority:
   *   1. Per-cue ContextAligner mapping (`alignedMap`) — exact sentence-level translation + lemma + gloss!
   *   2. Multi-word Phrase / Collocation table (`pack.phrases`) — e.g. "would like", "river bank", "right now".
   *   3. Local sentence-context sense scoring (`entry.senses[]` with neighbor `hints` / `prevHints` / `nextHints`).
   */
  class MultiReplacerEngine {
    constructor(pack, options) {
      this.recentShownWords = [];
      this.recentWindowMs = 5 * 60 * 1000;
      this.setLanguagePack(pack, options);
    }

    setLanguagePack(pack, options) {
      const p = pack || {};
      const opts = options || {};
      this.pairId = opts.pairId || p.pairId || "en->de";
      this.pairMeta = Registry.getPairMeta ? Registry.getPairMeta(this.pairId) : {
        id: this.pairId,
        source: p.source || "en",
        target: p.target || "de",
        srcDir: "ltr",
        tgtDir: "ltr",
        ttsLocale: "de-DE",
      };
      this.sourceLang = this.pairMeta.source;
      this.targetLang = this.pairMeta.target;

      // Normalized dictionaries: sourceKey -> entry
      this.dictionary = Object.create(null);
      const rawEntries = p.entries || p.dictionary || {};
      for (const [k, val] of Object.entries(rawEntries)) {
        if (!val) continue;
        const normKey = this._norm(k);
        if (!normKey) continue;
        this.dictionary[normKey] = this._normalizeEntry(val);
      }

      // Multi-word phrases: normalized lowercase phrase -> entry
      this.phrases = Object.create(null);
      this.maxPhraseWords = 1;
      const rawPhrases = p.phrases || {};
      for (const [phrase, val] of Object.entries(rawPhrases)) {
        if (!val) continue;
        const words = String(phrase)
          .trim()
          .split(/\s+/)
          .map((w) => this._norm(w))
          .filter(Boolean);
        if (words.length < 2) continue;
        const key = words.join(" ");
        this.phrases[key] = this._normalizeEntry(val);
        if (words.length > this.maxPhraseWords) this.maxPhraseWords = words.length;
      }

      // Optional polysemy overlay (merges senses[] onto existing base entries!)
      if (p.sensesOverlay) {
        for (const [k, overlay] of Object.entries(p.sensesOverlay)) {
          const normKey = this._norm(k);
          if (!normKey) continue;
          const existing = this.dictionary[normKey];
          const normalized = this._normalizeEntry(overlay);
          if (existing) {
            this.dictionary[normKey] = {
              ...existing,
              senses: normalized.senses || existing.senses,
            };
          } else {
            this.dictionary[normKey] = normalized;
          }
        }
      }

      // Inflected source form -> base dictionary key (or target lemma)
      this.lemmaMap = Object.create(null);
      const rawLemma = p.lemmaMap || {};
      for (const [k, v] of Object.entries(rawLemma)) {
        const nk = this._norm(k);
        if (nk) this.lemmaMap[nk] = this._norm(v);
      }

      // Reverse index for Quiz distractors
      this._allEntriesList = [];
      const seenLemmas = new Set();
      for (const [srcWord, entry] of Object.entries(this.dictionary)) {
        const lemma = entry.lemma || this._norm(entry.target);
        if (!lemma || seenLemmas.has(lemma)) continue;
        seenLemmas.add(lemma);
        this._allEntriesList.push({
          source: srcWord,
          english: srcWord, // compatibility with QuizModal
          target: entry.target,
          german: entry.target, // compatibility with QuizModal
          article: entry.article || "",
          fullTarget: entry.article ? `${entry.article} ${entry.target}` : entry.target,
          lemma,
          pos: entry.pos || "other",
        });
      }

      this.recentShownWords = [];
    }

    _norm(word) {
      if (Registry.normalizeSourceToken) {
        return Registry.normalizeSourceToken(word, this.sourceLang);
      }
      return String(word || "").trim().toLowerCase();
    }

    _normalizeEntry(raw) {
      const target = raw.target || raw.german || "";
      const article = raw.article || "";
      const lemma = String(raw.lemma || target).toLowerCase();
      const pos = raw.pos || "other";
      const rank = Number(raw.rank) || 500;
      const senses = Array.isArray(raw.senses)
        ? raw.senses.map((s) => ({
            target: s.target || s.german || target,
            article: s.article !== undefined ? s.article : "",
            lemma: String(s.lemma || s.target || s.german || lemma).toLowerCase(),
            pos: s.pos || pos,
            gloss: s.gloss || "",
            hints: Array.isArray(s.hints) ? s.hints.map((h) => this._norm(h)) : [],
            prevHints: Array.isArray(s.prevHints) ? s.prevHints.map((h) => this._norm(h)) : [],
            nextHints: Array.isArray(s.nextHints) ? s.nextHints.map((h) => this._norm(h)) : [],
            default: Boolean(s.default),
          }))
        : null;

      return {
        target,
        article,
        lemma,
        pos,
        rank,
        gloss: raw.gloss || "",
        senses,
      };
    }

    _lookupStatic(rawWord) {
      const candidates = Registry.getSourceLookupCandidates
        ? Registry.getSourceLookupCandidates(rawWord, this.sourceLang)
        : [this._norm(rawWord)];

      for (const cand of candidates) {
        if (this.dictionary[cand]) return { key: cand, entry: this.dictionary[cand] };
        const mapped = this.lemmaMap[cand];
        if (mapped && this.dictionary[mapped]) return { key: mapped, entry: this.dictionary[mapped] };
      }
      return null;
    }

    /**
     * Picks the best sense of a polysemous word using local sentence context:
     * - Scores prevHints (immediately preceding words), nextHints (immediately following words),
     *   and sentence-wide context hints!
     */
    _disambiguateSense(entry, wordTokens, wordPosIdx) {
      if (!entry || !Array.isArray(entry.senses) || entry.senses.length === 0) {
        return entry;
      }

      const prev1 = wordPosIdx > 0 ? wordTokens[wordPosIdx - 1] : "";
      const prev2 = wordPosIdx > 1 ? wordTokens[wordPosIdx - 2] : "";
      const next1 = wordPosIdx + 1 < wordTokens.length ? wordTokens[wordPosIdx + 1] : "";
      const next2 = wordPosIdx + 2 < wordTokens.length ? wordTokens[wordPosIdx + 2] : "";
      const sentenceSet = new Set(wordTokens);

      let bestSense = entry.senses.find((s) => s.default) || entry.senses[0];
      let bestScore = -1;

      for (const sense of entry.senses) {
        let score = sense.default ? 0.5 : 0;

        for (const h of sense.prevHints) {
          if (h === prev1) score += 4;
          else if (h === prev2) score += 2;
        }
        for (const h of sense.nextHints) {
          if (h === next1) score += 4;
          else if (h === next2) score += 2;
        }
        for (const h of sense.hints) {
          if (sentenceSet.has(h)) score += 3;
        }

        if (score > bestScore) {
          bestScore = score;
          bestSense = sense;
        }
      }

      return {
        ...entry,
        target: bestSense.target,
        article: bestSense.article,
        lemma: bestSense.lemma,
        pos: bestSense.pos || entry.pos,
        gloss: bestSense.gloss || "",
        disambiguated: bestScore >= 2,
      };
    }

    tokenize(text) {
      if (!text) return [];
      const matches = String(text).match(UNICODE_TOKEN_RE);
      return matches || [String(text)];
    }

    /**
     * Main replacement pipeline for a single subtitle cue.
     * Supports optional `alignedMap` (from ContextAligner) for LLM/NMT exact sentence-level meanings!
     */
    processCue(text, options) {
      const opts = options || {};
      const immersionPercent = Math.min(100, Math.max(0, Number(opts.immersionPercent) || 0));
      const vocab = opts.vocab || {};
      const cue = opts.cue || null;
      const recordRecent = opts.recordRecent !== false;
      const alignedMap = opts.alignedMap || null;

      const rawParts = this.tokenize(text);
      if (rawParts.length === 0) {
        return { tokens: [], swapped: [], hybridText: "" };
      }

      // Build parallel list of word-only indices for phrase matching & context window scoring
      const wordIndices = [];
      const normWords = [];
      for (let i = 0; i < rawParts.length; i++) {
        if (IS_WORD_RE.test(rawParts[i])) {
          wordIndices.push(i);
          normWords.push(this._norm(rawParts[i]));
        }
      }

      // Build candidate replacement slots (handling multi-word phrases first!)
      const slots = []; // { startRawIdx, endRawIdx, sourceText, normKey, resolved, isPhrase, priority, status, pinned }
      const consumedRaw = new Set();

      for (let wi = 0; wi < wordIndices.length; wi++) {
        const rawIdx = wordIndices[wi];
        if (consumedRaw.has(rawIdx)) continue;

        // Tier 1: Check exact per-cue ContextAligner mapping first!
        const normW = normWords[wi];
        let matched = null;
        if (alignedMap && alignedMap[normW]) {
          const al = alignedMap[normW];
          matched = {
            startRawIdx: rawIdx,
            endRawIdx: rawIdx,
            sourceText: rawParts[rawIdx],
            normKey: normW,
            resolved: {
              target: al.target || al.german || "",
              article: al.article || "",
              lemma: String(al.lemma || al.target || "").toLowerCase(),
              pos: al.pos || "noun",
              rank: Number(al.rank) || 250,
              gloss: al.gloss || "",
              contextAligned: true,
            },
            isPhrase: false,
          };
        }

        // Tier 2: Check multi-word phrases (longest match first, e.g. "would like", "river bank")
        if (!matched && this.maxPhraseWords >= 2) {
          const maxLen = Math.min(this.maxPhraseWords, wordIndices.length - wi);
          for (let len = maxLen; len >= 2; len--) {
            // Ensure only simple spaces between these words (no punctuation break)
            let contiguous = true;
            for (let k = 0; k < len - 1; k++) {
              const between = rawParts.slice(wordIndices[wi + k] + 1, wordIndices[wi + k + 1]).join("");
              if (!/^\s+$/.test(between)) {
                contiguous = false;
                break;
              }
            }
            if (!contiguous) continue;
            const phraseKey = normWords.slice(wi, wi + len).join(" ");
            if (this.phrases[phraseKey]) {
              const startRaw = wordIndices[wi];
              const endRaw = wordIndices[wi + len - 1];
              for (let r = startRaw; r <= endRaw; r++) consumedRaw.add(r);
              matched = {
                startRawIdx: startRaw,
                endRawIdx: endRaw,
                sourceText: rawParts.slice(startRaw, endRaw + 1).join(""),
                normKey: phraseKey,
                resolved: this.phrases[phraseKey],
                isPhrase: true,
              };
              break;
            }
          }
        }

        // Tier 3: Single-word dictionary + local context sense disambiguation
        if (!matched) {
          const hit = this._lookupStatic(rawParts[rawIdx]);
          if (hit && hit.entry && hit.entry.target) {
            const disambiguated = this._disambiguateSense(hit.entry, normWords, wi);
            matched = {
              startRawIdx: rawIdx,
              endRawIdx: rawIdx,
              sourceText: rawParts[rawIdx],
              normKey: hit.key,
              resolved: disambiguated,
              isPhrase: false,
            };
          }
        }

        if (matched && matched.resolved && matched.resolved.target) {
          const lemma = matched.resolved.lemma;
          const vEntry = vocab[lemma];
          const status = vEntry ? vEntry.status : "new";
          const pinned = status === "known" || status === "mastered";
          const posW = POS_WEIGHT[matched.resolved.pos] || 1.3;
          const jitter = (hashString(`${lemma}|${normW}`) % 100) / 1000;
          const priority = (matched.resolved.rank || 500) * posW + jitter;

          slots.push({
            ...matched,
            lemma,
            status,
            pinned,
            priority,
          });
        }
      }

      // Compute exact target swap budget for immersionPercent
      const totalWords = Math.max(1, wordIndices.length);
      const targetSwapCount =
        immersionPercent >= 100
          ? slots.length
          : immersionPercent <= 0
          ? 0
          : Math.max(1, Math.round((totalWords * immersionPercent) / 100));

      const chosenStarts = new Set();
      // Always include known / mastered words (pinned!)
      for (const s of slots) {
        if (s.pinned) chosenStarts.add(s.startRawIdx);
      }

      // Fill remaining budget prioritizing meaningful nouns/adjectives/verbs first
      const unpinned = slots
        .filter((s) => !s.pinned)
        .sort((a, b) => a.priority - b.priority);

      for (const s of unpinned) {
        if (chosenStarts.size >= targetSwapCount) break;
        // Avoid replacing pure function words at very low immersion (< 25%) unless no content words exist
        if (immersionPercent < 25 && s.resolved.pos === "func" && chosenStarts.size >= 1) {
          continue;
        }
        chosenStarts.add(s.startRawIdx);
      }

      // Render final token list preserving exact whitespace & punctuation
      const slotByStart = new Map();
      for (const s of slots) {
        if (chosenStarts.has(s.startRawIdx)) {
          slotByStart.set(s.startRawIdx, s);
        }
      }

      const tokens = [];
      const swapped = [];
      let i = 0;
      while (i < rawParts.length) {
        const slot = slotByStart.get(i);
        if (slot) {
          const r = slot.resolved;
          const displayText = matchCase(slot.sourceText, r.target, this.targetLang, r.pos);
          const fullTarget = r.article ? `${r.article} ${r.target}` : r.target;

          const tokenObj = {
            text: displayText,
            replaced: true,
            lemma: slot.lemma,
            target: r.target,
            german: r.target, // compatibility with shared overlay/quiz/summary
            article: r.article || "",
            fullTarget,
            fullGerman: fullTarget, // compatibility with shared overlay/quiz/summary
            sourceWord: slot.sourceText,
            english: slot.sourceText,
            originalEnglish: slot.sourceText,
            gloss: r.gloss || "",
            pos: r.pos || "other",
            status: slot.status,
            targetLang: this.targetLang,
            tgtDir: this.pairMeta.tgtDir || "ltr",
            contextAligned: Boolean(r.contextAligned || r.disambiguated),
          };
          tokens.push(tokenObj);
          swapped.push({
            ...tokenObj,
            displayGerman: displayText,
          });
          i = slot.endRawIdx + 1;
        } else {
          tokens.push({ text: rawParts[i], replaced: false });
          i += 1;
        }
      }

      const hybridText = tokens.map((t) => t.text).join("");

      if (recordRecent && swapped.length > 0) {
        const now = Date.now();
        for (const item of swapped) {
          this.recentShownWords.push({
            lemma: item.lemma,
            german: item.german,
            article: item.article,
            fullGerman: item.fullGerman,
            english: item.english,
            gloss: item.gloss,
            pos: item.pos,
            status: item.status,
            sentence: hybridText,
            originalSentence: text,
            cue,
            shownAt: now,
          });
        }
        const cutoff = now - this.recentWindowMs;
        this.recentShownWords = this.recentShownWords.filter((w) => w.shownAt >= cutoff).slice(-120);
      }

      return { tokens, swapped, hybridText };
    }

    getRecentShownWords() {
      const cutoff = Date.now() - this.recentWindowMs;
      this.recentShownWords = this.recentShownWords.filter((w) => w.shownAt >= cutoff);
      return this.recentShownWords.slice();
    }

    clearRecent() {
      this.recentShownWords = [];
    }

    getDistractors(excludeLemma, count = 3) {
      const excl = String(excludeLemma || "").toLowerCase();
      const pool = this._allEntriesList.filter((e) => e.lemma !== excl);
      const out = [];
      const used = new Set();
      for (let i = 0; i < pool.length && out.length < count; i++) {
        const pick = pool[Math.floor(Math.random() * pool.length)];
        if (pick && !used.has(pick.english)) {
          used.add(pick.english);
          out.push(pick);
        }
      }
      return out;
    }
  }

  if (typeof global !== "undefined") {
    global.DeutschStream = global.DeutschStream || {};
    global.DeutschStream.MultiReplacerEngine = MultiReplacerEngine;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { MultiReplacerEngine };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
