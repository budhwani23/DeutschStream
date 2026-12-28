(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  function normalizeToken(word) {
    return String(word || "")
      .toLowerCase()
      .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
  }

  /**
   * Keeps live streaming captions short (default 7 words max per view) and strictly
   * non-repeating both within a growing utterance and across utterance boundaries.
   */
  class LiveCaptionChunker {
    constructor(options) {
      const opts = options || {};
      this.maxWordsPerView = Math.max(4, Math.min(12, Number(opts.maxWordsPerView) || 7));

      this._utteranceOffset = 0;       // Word index where the current visible page starts
      this._utteranceActive = false;   // True while receiving partial updates of an utterance
      this._lastUtteranceWords = [];   // Normalized words of previous partial
      this._lastCommittedTail = [];    // Normalized trailing words of last finished utterance
      this._lastCommittedAt = 0;
      this._lastDisplayedText = "";
    }

    reset() {
      this._utteranceOffset = 0;
      this._utteranceActive = false;
      this._lastUtteranceWords = [];
      this._lastCommittedTail = [];
      this._lastCommittedAt = 0;
      this._lastDisplayedText = "";
    }

    /**
     * Strips leading words of a brand-new utterance if they duplicate the trailing words
     * of the immediately preceding finalized chunk (e.g., from audio overlap or ASR re-emit).
     */
    _stripBoundaryOverlap(words, now) {
      if (!words.length || !this._lastCommittedTail.length) return words;
      // Only dedupe recent adjacent utterances (< 3.5s apart)
      if (now - this._lastCommittedAt > 3500) return words;

      const normNew = words.map(normalizeToken);
      const prev = this._lastCommittedTail;
      const maxCheck = Math.min(5, prev.length, normNew.length);

      // Prefer longest multi-word overlap (2..5 words)
      for (let k = maxCheck; k >= 2; k--) {
        let match = true;
        for (let i = 0; i < k; i++) {
          const a = prev[prev.length - k + i];
          const b = normNew[i];
          if (!a || a !== b) {
            match = false;
            break;
          }
        }
        if (match) {
          return words.slice(k);
        }
      }

      // Single-word overlap only for immediate mid-speech splits (<1.5s) and non-trivial words
      if (now - this._lastCommittedAt <= 1500 && prev.length > 0 && normNew.length > 0) {
        const lastPrev = prev[prev.length - 1];
        const firstNew = normNew[0];
        if (lastPrev && lastPrev.length >= 4 && lastPrev === firstNew) {
          return words.slice(1);
        }
      }

      return words;
    }

    /**
     * Process an incoming streaming ASR update.
     * Returns { text, isNewChunk, isNewUtterance, skip } where:
     * - `text` is a short (<= maxWordsPerView) non-repeating caption chunk
     * - `isNewChunk` is true when advancing to a fresh page/utterance (caller should reset German locks)
     */
    push(rawText, isFinal, nowMs) {
      const now = nowMs || Date.now();
      const cleaned = String(rawText || "").replace(/\s+/g, " ").trim();
      if (!cleaned) return { text: "", isNewChunk: false, isNewUtterance: false, skip: true };

      let words = cleaned.split(" ").filter(Boolean);
      if (words.length === 0) return { text: "", isNewChunk: false, isNewUtterance: false, skip: true };

      const normWords = words.map(normalizeToken);
      let isNewUtterance = !this._utteranceActive;

      // Detect if ASR switched to a completely new sentence without sending isFinal first
      if (this._utteranceActive && this._lastUtteranceWords.length > 0) {
        const prevFirst = this._lastUtteranceWords[0];
        const curFirst = normWords[0];
        const prevSecond = this._lastUtteranceWords[1] || "";
        const curSecond = normWords[1] || "";
        const sharesStart =
          (prevFirst && curFirst && prevFirst === curFirst) ||
          (prevSecond && curSecond && prevSecond === curSecond);
        if (!sharesStart && words.length + 2 < this._lastUtteranceWords.length) {
          isNewUtterance = true;
        }
      }

      let isNewChunk = false;
      if (isNewUtterance) {
        words = this._stripBoundaryOverlap(words, now);
        if (words.length === 0) {
          if (isFinal) {
            this._utteranceActive = false;
            this._utteranceOffset = 0;
            this._lastUtteranceWords = [];
          }
          return { text: "", isNewChunk: false, isNewUtterance: true, skip: true };
        }
        this._utteranceOffset = 0;
        this._utteranceActive = true;
        isNewChunk = true;
      }

      // Advance non-overlapping page cleanly whenever the current chunk exceeds maxWordsPerView
      // Example (max=7): words 0..6 -> Page 0; word 7 arrives -> offset jumps to 7 (words 7..13)
      const prevOffset = this._utteranceOffset;
      while (words.length - this._utteranceOffset > this.maxWordsPerView) {
        this._utteranceOffset += this.maxWordsPerView;
      }
      if (this._utteranceOffset !== prevOffset) {
        isNewChunk = true;
      }

      // Guard if ASR revision slightly shortened the text below current offset
      // (e.g. Deepgram emits is_final for the first clause while interim already passed page boundary)
      let slice = words.slice(this._utteranceOffset);
      if (slice.length === 0) {
        if (isFinal) {
          // Record the finalized tail so the next clause's leading words never duplicate,
          // and reset cleanly without blanking or freezing the current view!
          this._lastCommittedTail = words.map(normalizeToken).filter(Boolean).slice(-6);
          this._lastCommittedAt = now;
          this._utteranceActive = false;
          this._utteranceOffset = 0;
          this._lastUtteranceWords = [];
          return { text: this._lastDisplayedText, isNewChunk: false, isNewUtterance, skip: true };
        }
        // Interim slightly contracted (e.g. "any more" -> "anymore"): step back gracefully to keep showing live tail
        const safeOffset = Math.max(0, words.length - Math.min(this.maxWordsPerView, words.length));
        slice = words.slice(safeOffset);
      }

      const displayText = slice.join(" ");
      this._lastUtteranceWords = words.map(normalizeToken);
      this._lastDisplayedText = displayText;

      if (isFinal) {
        this._lastCommittedTail = words.map(normalizeToken).filter(Boolean).slice(-6);
        this._lastCommittedAt = now;
        this._utteranceActive = false;
        this._utteranceOffset = 0;
        this._lastUtteranceWords = [];
      }

      return {
        text: displayText,
        isNewChunk,
        isNewUtterance,
        skip: false,
      };
    }
  }

  DS.LiveCaptionChunker = LiveCaptionChunker;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { LiveCaptionChunker, normalizeToken };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
