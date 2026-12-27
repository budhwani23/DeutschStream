(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  const RECENT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
  const TOKEN_REGEX = /([A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’][A-Za-z]+)?)|([^A-Za-zÀ-ÖØ-öø-ÿ]+)/g;

  const IRREGULAR_EN_STEMS = {
    men: "man",
    women: "woman",
    children: "child",
    feet: "foot",
    teeth: "tooth",
    mice: "mouse",
    lives: "life",
    knives: "knife",
    wives: "wife",
    leaves: "leaf",
    wolves: "wolf",
    better: "good",
    best: "good",
    worse: "bad",
    worst: "bad",
    went: "go",
    gone: "go",
    came: "come",
    saw: "see",
    seen: "see",
    spoke: "speak",
    spoken: "speak",
    said: "say",
    told: "tell",
    knew: "know",
    known: "know",
    thought: "think",
    understood: "understand",
    forgot: "forget",
    forgotten: "forget",
    wrote: "write",
    written: "write",
    made: "make",
    built: "build",
    broke: "break",
    broken: "break",
    ate: "eat",
    eaten: "eat",
    drank: "drink",
    drunk: "drink",
    slept: "sleep",
    ran: "run",
    flew: "fly",
    swam: "swim",
    drove: "drive",
    driven: "drive",
    left: "leave",
    began: "begin",
    begun: "begin",
    gave: "give",
    given: "give",
    took: "take",
    taken: "take",
    brought: "bring",
    held: "hold",
    kept: "keep",
    stood: "stand",
    sat: "sit",
    fell: "fall",
    fallen: "fall",
    threw: "throw",
    thrown: "throw",
    caught: "catch",
    felt: "feel",
    sang: "sing",
    sung: "sing",
    won: "win",
    lost: "lose",
    found: "find",
    bought: "buy",
    sold: "sell",
    paid: "pay",
    spent: "spend",
    sent: "send",
    met: "meet",
    grew: "grow",
    grown: "grow",
    became: "become",
    stole: "steal",
    stolen: "steal",
  };

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function applyCase(originalWord, germanWord, pos) {
    if (!originalWord || !germanWord) return germanWord;
    if (
      originalWord.length > 1 &&
      originalWord === originalWord.toUpperCase() &&
      originalWord !== originalWord.toLowerCase()
    ) {
      return germanWord.toUpperCase();
    }
    const first = originalWord.charAt(0);
    if (first === first.toUpperCase() && first !== first.toLowerCase()) {
      return germanWord.charAt(0).toUpperCase() + germanWord.slice(1);
    }
    if (pos === "noun") {
      return germanWord.charAt(0).toUpperCase() + germanWord.slice(1);
    }
    return germanWord;
  }

  function lookupEnglishWord(word, dictionary) {
    if (!word || !dictionary) return null;
    const lower = word.toLowerCase().replace(/’/g, "'");
    if (Object.prototype.hasOwnProperty.call(dictionary, lower)) {
      return { baseEnglish: lower, entry: dictionary[lower] };
    }

    // Possessive 's -> base noun (e.g. company's -> company)
    if (lower.endsWith("'s") && lower.length > 3) {
      const bare = lower.slice(0, -2);
      if (Object.prototype.hasOwnProperty.call(dictionary, bare)) {
        return { baseEnglish: bare, entry: dictionary[bare] };
      }
    }

    // Irregular English inflections
    if (Object.prototype.hasOwnProperty.call(IRREGULAR_EN_STEMS, lower)) {
      const stem = IRREGULAR_EN_STEMS[lower];
      if (Object.prototype.hasOwnProperty.call(dictionary, stem)) {
        return { baseEnglish: stem, entry: dictionary[stem] };
      }
    }

    // Regular English plural / verb / adverb / comparative endings
    if (lower.length > 3) {
      const candidates = [];
      if (lower.endsWith("ies") && lower.length > 4) {
        candidates.push(lower.slice(0, -3) + "y");
      }
      if (lower.endsWith("ied") && lower.length > 4) {
        candidates.push(lower.slice(0, -3) + "y");
      }
      if (lower.endsWith("ily") && lower.length > 5) {
        candidates.push(lower.slice(0, -3) + "y");
      }
      if (lower.endsWith("ly") && lower.length > 4) {
        candidates.push(lower.slice(0, -2));
        candidates.push(lower.slice(0, -2) + "e");
        candidates.push(lower.slice(0, -1) + "e");
      }
      if (lower.endsWith("es") && lower.length > 4) {
        candidates.push(lower.slice(0, -2));
        candidates.push(lower.slice(0, -1));
      } else if (lower.endsWith("s") && !lower.endsWith("ss")) {
        candidates.push(lower.slice(0, -1));
      }
      if (lower.endsWith("ing") && lower.length > 5) {
        candidates.push(lower.slice(0, -3));
        candidates.push(lower.slice(0, -3) + "e");
        if (lower[lower.length - 4] === lower[lower.length - 5]) {
          candidates.push(lower.slice(0, -4));
        }
      }
      if (lower.endsWith("ed") && lower.length > 4) {
        candidates.push(lower.slice(0, -2));
        candidates.push(lower.slice(0, -1));
        if (lower[lower.length - 3] === lower[lower.length - 4]) {
          candidates.push(lower.slice(0, -3));
        }
      }
      if (lower.endsWith("ier") && lower.length > 4) {
        candidates.push(lower.slice(0, -3) + "y");
      } else if (lower.endsWith("er") && lower.length > 4) {
        candidates.push(lower.slice(0, -2));
        candidates.push(lower.slice(0, -1));
        if (lower[lower.length - 3] === lower[lower.length - 4]) {
          candidates.push(lower.slice(0, -3));
        }
      }
      if (lower.endsWith("iest") && lower.length > 5) {
        candidates.push(lower.slice(0, -4) + "y");
      } else if (lower.endsWith("est") && lower.length > 5) {
        candidates.push(lower.slice(0, -3));
        candidates.push(lower.slice(0, -2));
        if (lower[lower.length - 4] === lower[lower.length - 5]) {
          candidates.push(lower.slice(0, -4));
        }
      }

      for (const cand of candidates) {
        if (Object.prototype.hasOwnProperty.call(dictionary, cand)) {
          return { baseEnglish: cand, entry: dictionary[cand] };
        }
      }
    }

    return null;
  }

  const VERB_PRECEDERS = new Set([
    "i", "you", "we", "they", "he", "she", "it",
    "to", "will", "would", "can", "could", "should", "must", "might", "may",
    "do", "does", "did", "don't", "doesn't", "didn't", "won't", "can't", "wouldn't",
    "really", "also", "always", "never", "still", "actually", "just", "even",
    "probably", "definitely", "usually", "often", "sometimes", "people", "who", "that",
  ]);

  const NOUN_PRECEDERS = new Set([
    "a", "an", "the", "my", "your", "his", "her", "its", "our", "their",
    "this", "that", "these", "those", "some", "any", "every", "each", "no",
    "one", "two", "three", "new", "old", "big", "small", "good", "bad",
    "human", "legal", "civil", "equal", "first", "next", "last", "other",
  ]);

  const BODY_PRECEDERS = new Set([
    "my", "your", "his", "her", "their", "our", "the", "lower", "upper", "sore", "broken",
  ]);

  const TIME_FOLLOWERS = new Set([
    "year", "years", "month", "months", "week", "weeks", "day", "days",
    "decade", "decades", "century", "centuries", "hour", "hours", "few", "several",
  ]);

  function disambiguateEntry(original, baseEnglish, entry, prevWord, nextWord) {
    if (!entry) return entry;
    const prev = (prevWord || "").toLowerCase().replace(/’/g, "'");
    const next = (nextWord || "").toLowerCase().replace(/’/g, "'");

    switch (baseEnglish) {
      case "like": {
        // "I like", "would like", "don't like", "to like" -> mögen; otherwise "wie" (like Amazon, looks like)
        const isVerbContext =
          (prev &&
            (prev === "i" ||
              prev === "you" ||
              prev === "we" ||
              prev === "they" ||
              prev === "to" ||
              prev === "would" ||
              prev === "don't" ||
              prev === "doesn't" ||
              prev === "didn't" ||
              prev === "really" ||
              prev === "also" ||
              prev === "always" ||
              prev === "never")) ||
          original.toLowerCase() === "liked" ||
          original.toLowerCase() === "liking";
        if (isVerbContext && next !== "a" && next !== "the" && next !== "this" && next !== "that") {
          return { ...entry, german: "mögen", article: null, lemma: "mögen", pos: "verb" };
        }
        return { ...entry, german: "wie", article: null, lemma: "wie", pos: "func" };
      }

      case "back": {
        if (BODY_PRECEDERS.has(prev) && next !== "to" && next !== "in" && next !== "on" && next !== "at") {
          return { ...entry, german: "Rücken", article: "der", lemma: "rücken", pos: "noun" };
        }
        return { ...entry, german: "zurück", article: null, lemma: "zurück", pos: "adv" };
      }

      case "right": {
        if (next === "now" || next === "here" || next === "there" || next === "away") {
          return { ...entry, german: "genau", article: null, lemma: "genau", pos: "adv" };
        }
        if (
          prev === "human" ||
          prev === "civil" ||
          prev === "legal" ||
          prev === "every" ||
          original.toLowerCase() === "rights"
        ) {
          return { ...entry, german: "Recht", article: "das", lemma: "recht", pos: "noun" };
        }
        if (prev === "the" || prev === "your" || prev === "my" || prev === "on") {
          return { ...entry, german: "rechts", article: null, lemma: "rechts", pos: "adv" };
        }
        return { ...entry, german: "richtig", article: null, lemma: "richtig", pos: "adj" };
      }

      case "may": {
        const isCapitalized = original.charAt(0) === "M" && prev !== "";
        if (isCapitalized || prev === "in" || prev === "of" || prev === "since" || prev === "until") {
          return { ...entry, german: "Mai", article: "der", lemma: "mai", pos: "noun" };
        }
        return { ...entry, german: "kann", article: null, lemma: "können", pos: "func" };
      }

      case "watch": {
        if (
          NOUN_PRECEDERS.has(prev) &&
          original.toLowerCase() !== "watching" &&
          original.toLowerCase() !== "watched"
        ) {
          return { ...entry, german: "Uhr", article: "die", lemma: "uhr", pos: "noun" };
        }
        return { ...entry, german: "anschauen", article: null, lemma: "anschauen", pos: "verb" };
      }

      case "kind": {
        if (next === "of" || prev === "what" || prev === "this" || prev === "that" || prev === "some" || prev === "any" || prev === "all" || original.toLowerCase() === "kinds") {
          return { ...entry, german: "Art", article: "die", lemma: "art", pos: "noun" };
        }
        return entry;
      }

      case "pretty": {
        if (next && !NOUN_PRECEDERS.has(next) && prev !== "a" && prev !== "very" && prev !== "so") {
          return { ...entry, german: "ziemlich", article: null, lemma: "ziemlich", pos: "adv" };
        }
        return entry;
      }

      case "past": {
        if (TIME_FOLLOWERS.has(next)) {
          return { ...entry, german: "vergangen", article: null, lemma: "vergangen", pos: "adj" };
        }
        return entry;
      }

      case "second": {
        if (prev === "the" || prev === "my" || prev === "our" || prev === "your" || (next && !TIME_FOLLOWERS.has(next) && prev !== "a" && prev !== "one" && prev !== "per" && original.toLowerCase() !== "seconds")) {
          return { ...entry, german: "zweite", article: null, lemma: "zweite", pos: "adj" };
        }
        return entry;
      }

      case "work": {
        if (VERB_PRECEDERS.has(prev) && !NOUN_PRECEDERS.has(prev)) {
          return { ...entry, german: "arbeiten", article: null, lemma: "arbeiten", pos: "verb" };
        }
        return entry;
      }

      case "change": {
        if (VERB_PRECEDERS.has(prev) && !NOUN_PRECEDERS.has(prev)) {
          return { ...entry, german: "ändern", article: null, lemma: "ändern", pos: "verb" };
        }
        return entry;
      }

      case "plan": {
        if (VERB_PRECEDERS.has(prev) && !NOUN_PRECEDERS.has(prev)) {
          return { ...entry, german: "planen", article: null, lemma: "planen", pos: "verb" };
        }
        return entry;
      }

      default:
        return entry;
    }
  }

  function getPosPriorityOffset(pos) {
    switch (pos) {
      case "noun":
        return 0;
      case "adj":
        return 80;
      case "verb":
        return 260;
      case "adv":
        return 450;
      case "func":
        return 4000;
      default:
        return 600;
    }
  }

  class ReplacerEngine {
    constructor(dictionary, lemmaMap) {
      this.dictionary = dictionary || {};
      this.lemmaMap = lemmaMap || {};
      this.recentShownWords = [];
      this._seenCueKeys = new Set();
    }

    setData(dictionary, lemmaMap) {
      this.dictionary = dictionary || {};
      this.lemmaMap = lemmaMap || {};
    }

    resolveLemma(wordOrLemma) {
      if (!wordOrLemma) return "";
      const lower = String(wordOrLemma).toLowerCase().trim();
      if (Object.prototype.hasOwnProperty.call(this.lemmaMap, lower)) {
        return this.lemmaMap[lower];
      }
      return lower;
    }

    /**
     * Transform an English cue string into tokenized hybrid EN/DE output.
     *
     * @param {string} text
     * @param {Object} options
     * @param {number} options.immersionPercent (1..100)
     * @param {Object} options.vocab (map keyed by German lemma)
     * @param {Object} [options.cue] ({ startTime, endTime, text })
     * @param {boolean} [options.recordRecent=true]
     * @returns {{ tokens: Array, hybridText: string, swapped: Array }}
     */
    processCue(text, options) {
      const opts = options || {};
      const immersionPercent = Math.min(
        100,
        Math.max(0, Number(opts.immersionPercent ?? 10))
      );
      const vocab = opts.vocab || {};
      const recordRecent = opts.recordRecent !== false;

      if (!text || typeof text !== "string") {
        return { tokens: [], hybridText: "", swapped: [] };
      }

      const tokens = [];
      const wordIndices = [];
      let match;
      TOKEN_REGEX.lastIndex = 0;

      while ((match = TOKEN_REGEX.exec(text)) !== null) {
        if (match[1]) {
          const original = match[1];
          const idx = tokens.length;
          tokens.push({
            type: "word",
            original,
            text: original,
            replaced: false,
            candidate: null,
          });
          wordIndices.push(idx);
        } else if (match[2]) {
          tokens.push({
            type: "separator",
            original: match[2],
            text: match[2],
            replaced: false,
          });
        }
      }

      // Resolve candidates with neighboring word context for homograph disambiguation
      for (let wi = 0; wi < wordIndices.length; wi++) {
        const idx = wordIndices[wi];
        const tok = tokens[idx];
        const lookup = lookupEnglishWord(tok.original, this.dictionary);
        if (!lookup) continue;

        const prevWord = wi > 0 ? tokens[wordIndices[wi - 1]].original : "";
        const nextWord = wi < wordIndices.length - 1 ? tokens[wordIndices[wi + 1]].original : "";
        const entry = disambiguateEntry(
          tok.original,
          lookup.baseEnglish,
          lookup.entry,
          prevWord,
          nextWord
        );

        const lemma = this.resolveLemma(entry.lemma || entry.german);
        const vocabEntry = vocab[lemma];
        const status = vocabEntry ? vocabEntry.status : "new";
        tok.candidate = {
          baseEnglish: lookup.baseEnglish,
          entry,
          lemma,
          status,
          isKnown: status === "known" || status === "mastered",
          priority: getPosPriorityOffset(entry.pos) + (Number(entry.rank) || 999),
        };
      }

      const totalWords = wordIndices.length;
      if (totalWords === 0) {
        return { tokens, hybridText: text, swapped: [] };
      }

      // 1. Always swap known/mastered words regardless of slider
      let swappedCount = 0;
      const eligibleCandidates = [];

      for (const idx of wordIndices) {
        const tok = tokens[idx];
        if (!tok.candidate) continue;
        if (tok.candidate.isKnown) {
          tok.replaced = true;
          swappedCount += 1;
        } else {
          eligibleCandidates.push(idx);
        }
      }

      // 2. Swap additional eligible words up to immersionPercent
      if (immersionPercent > 0 && eligibleCandidates.length > 0) {
        let targetTotal;
        if (immersionPercent >= 100) {
          targetTotal = totalWords;
        } else {
          const exact = (totalWords * immersionPercent) / 100;
          const whole = Math.floor(exact);
          const frac = (exact - whole) * 100;
          const cueHash = hashString(text.toLowerCase());
          targetTotal = whole + (cueHash % 100 < frac ? 1 : 0);
        }

        const extraSlots = Math.max(0, targetTotal - swappedCount);
        if (extraSlots > 0) {
          // Prioritize high-frequency nouns & adjectives first
          eligibleCandidates.sort((a, b) => {
            const ca = tokens[a].candidate;
            const cb = tokens[b].candidate;
            if (ca.priority !== cb.priority) return ca.priority - cb.priority;
            return a - b;
          });

          const chosen = eligibleCandidates.slice(0, extraSlots);
          for (const idx of chosen) {
            tokens[idx].replaced = true;
          }
        }
      }

      // 3. Build final token display text & swapped metadata
      const swapped = [];
      for (const tok of tokens) {
        if (tok.replaced && tok.candidate) {
          const entry = tok.candidate.entry;
          const displayGerman = applyCase(tok.original, entry.german, entry.pos);
          const fullGerman = entry.article
            ? `${entry.article} ${entry.german}`
            : entry.german;

          tok.text = displayGerman;
          tok.lemma = tok.candidate.lemma;
          tok.german = entry.german;
          tok.article = entry.article || null;
          tok.fullGerman = fullGerman;
          tok.english = tok.candidate.baseEnglish;
          tok.originalEnglish = tok.original;
          tok.status = tok.candidate.status;
          tok.cefr = entry.cefr || "A1";
          tok.rank = entry.rank || 999;
          tok.pos = entry.pos || "other";

          swapped.push({
            lemma: tok.lemma,
            german: entry.german,
            article: tok.article,
            fullGerman: fullGerman,
            displayGerman: displayGerman,
            english: tok.english,
            originalEnglish: tok.original,
            status: tok.status,
            pos: tok.pos,
          });
        }
        delete tok.candidate;
      }

      const hybridText = tokens.map((t) => t.text).join("");

      if (recordRecent && swapped.length > 0) {
        this._recordRecentSwaps(swapped, text, hybridText, opts.cue || null);
      }

      return { tokens, hybridText, swapped };
    }

    _recordRecentSwaps(swapped, originalText, hybridText, cue) {
      const now = Date.now();
      const cueKey = cue
        ? `${Math.round((cue.startTime || 0) * 10)}|${originalText}`
        : originalText;

      const isNewCue = !this._seenCueKeys.has(cueKey);
      if (isNewCue) {
        this._seenCueKeys.add(cueKey);
        if (this._seenCueKeys.size > 400) {
          this._seenCueKeys.clear();
          this._seenCueKeys.add(cueKey);
        }
      }

      for (const item of swapped) {
        // Keep quizzes focused on meaningful vocabulary rather than bare function words
        if (item.pos === "func") continue;
        // Keep latest appearance per lemma in recent buffer
        const existingIdx = this.recentShownWords.findIndex(
          (w) => w.lemma === item.lemma
        );
        const record = {
          lemma: item.lemma,
          german: item.german,
          article: item.article,
          fullGerman: item.fullGerman,
          displayGerman: item.displayGerman,
          english: item.english,
          originalEnglish: item.originalEnglish,
          sentence: hybridText,
          originalSentence: originalText,
          cue: cue
            ? {
                startTime: cue.startTime,
                endTime: cue.endTime,
                text: cue.text || originalText,
              }
            : null,
          shownAt: now,
          isFirstForCue: isNewCue,
        };

        if (existingIdx >= 0) {
          this.recentShownWords[existingIdx] = record;
        } else {
          this.recentShownWords.push(record);
        }
      }

      this.pruneRecentWords(now);
    }

    pruneRecentWords(now) {
      const cutoff = (now || Date.now()) - RECENT_WINDOW_MS;
      this.recentShownWords = this.recentShownWords.filter(
        (w) => w.shownAt >= cutoff
      );
    }

    getRecentShownWords() {
      this.pruneRecentWords();
      return this.recentShownWords.slice();
    }

    clearRecent() {
      this.recentShownWords = [];
      this._seenCueKeys.clear();
    }

    getDistractors(targetLemma, count) {
      const needed = count || 3;
      const targetEntry = Object.values(this.dictionary).find(
        (e) => e.lemma === targetLemma
      );
      const targetPos = targetEntry ? targetEntry.pos : null;

      const pool = [];
      const seenEnglish = new Set();
      if (targetEntry) {
        const targetEn = Object.keys(this.dictionary).find(
          (k) => this.dictionary[k] === targetEntry
        );
        if (targetEn) seenEnglish.add(targetEn);
      }

      for (const [en, entry] of Object.entries(this.dictionary)) {
        if (entry.lemma === targetLemma) continue;
        if (seenEnglish.has(en)) continue;
        if (targetPos && entry.pos !== targetPos) continue;
        seenEnglish.add(en);
        pool.push({
          english: en,
          german: entry.german,
          article: entry.article,
          fullGerman: entry.article ? `${entry.article} ${entry.german}` : entry.german,
          lemma: entry.lemma,
        });
      }

      // Shuffle sample cleanly
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = pool[i];
        pool[i] = pool[j];
        pool[j] = tmp;
      }

      return pool.slice(0, needed);
    }
  }

  DS.ReplacerEngine = ReplacerEngine;
  DS.lookupEnglishWord = lookupEnglishWord;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { ReplacerEngine, lookupEnglishWord, applyCase };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
