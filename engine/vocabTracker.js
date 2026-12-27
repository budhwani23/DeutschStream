(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  const DAY_MS = 24 * 60 * 60 * 1000;
  const MAX_SCENES = 3;
  const MIN_EASE_FACTOR = 1.3;
  const DEFAULT_EASE_FACTOR = 2.5;

  function normalizeLemma(lemma) {
    return String(lemma || "").trim().toLowerCase();
  }

  function buildTimestampedUrl(pageUrl, timestampSeconds) {
    if (!pageUrl || typeof pageUrl !== "string") return "";
    const secs = Math.max(0, Math.floor(Number(timestampSeconds) || 0));
    try {
      const url = new URL(pageUrl);
      const host = url.hostname.toLowerCase();
      if (host.includes("youtube.com") || host.includes("youtu.be")) {
        url.searchParams.set("t", `${secs}s`);
        return url.toString();
      }
      if (host.includes("vimeo.com")) {
        url.hash = `t=${secs}s`;
        return url.toString();
      }
      if (host.includes("netflix.com")) {
        url.searchParams.set("t", String(secs));
        return url.toString();
      }
      url.hash = `t=${secs}s`;
      return url.toString();
    } catch (_) {
      return pageUrl;
    }
  }

  function createEmptyEntry(meta) {
    const m = meta || {};
    const fullGerman =
      m.fullGerman ||
      (m.article && m.german ? `${m.article} ${m.german}` : m.german || "");
    return {
      german: fullGerman,
      english: m.english || "",
      status: "new",
      correctStreak: 0,
      timesSeen: 0,
      timesTested: 0,
      lastTestedAt: 0,
      nextReviewAt: 0,
      easeFactor: DEFAULT_EASE_FACTOR,
      intervalDays: 0,
      scenes: [],
    };
  }

  /**
   * Pure SM-2 + mastery state machine transition.
   */
  function computeNextVocabEntry(existingEntry, isCorrect, sceneContext, wordMeta, nowMs) {
    const now = typeof nowMs === "number" ? nowMs : Date.now();
    const entry = existingEntry
      ? {
          ...createEmptyEntry(wordMeta),
          ...existingEntry,
          scenes: Array.isArray(existingEntry.scenes)
            ? existingEntry.scenes.slice()
            : [],
        }
      : createEmptyEntry(wordMeta);

    if (wordMeta) {
      if (!entry.german) {
        entry.german =
          wordMeta.fullGerman ||
          (wordMeta.article && wordMeta.german
            ? `${wordMeta.article} ${wordMeta.german}`
            : wordMeta.german || "");
      }
      if (!entry.english && wordMeta.english) {
        entry.english = wordMeta.english;
      }
    }

    entry.timesTested = (Number(entry.timesTested) || 0) + 1;
    entry.lastTestedAt = now;

    let ef = Number(entry.easeFactor) || DEFAULT_EASE_FACTOR;
    let intervalDays = Number(entry.intervalDays) || 0;

    if (isCorrect) {
      const streak = (Number(entry.correctStreak) || 0) + 1;
      entry.correctStreak = streak;

      // Promotion thresholds: 1 -> learning, 3 -> known, 6 -> mastered
      if (streak >= 6) {
        entry.status = "mastered";
      } else if (streak >= 3) {
        entry.status = "known";
      } else {
        entry.status = "learning";
      }

      // SM-2 quality q = 4 for early streak, 5 for sustained mastery
      const q = streak >= 3 ? 5 : 4;
      ef = ef + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
      ef = Math.max(MIN_EASE_FACTOR, Math.round(ef * 100) / 100);

      if (streak === 1) {
        intervalDays = 1;
      } else if (streak === 2) {
        intervalDays = 6;
      } else {
        intervalDays = Math.max(1, Math.round((intervalDays || 6) * ef));
      }

      entry.easeFactor = ef;
      entry.intervalDays = intervalDays;
      entry.nextReviewAt = now + intervalDays * DAY_MS;
    } else {
      // Wrong answer: reset streak, demote to learning, +24h review, save scene
      entry.correctStreak = 0;
      entry.status = "learning";
      ef = Math.max(MIN_EASE_FACTOR, Math.round((ef - 0.2) * 100) / 100);
      entry.easeFactor = ef;
      entry.intervalDays = 1;
      entry.nextReviewAt = now + DAY_MS;

      if (sceneContext && sceneContext.sentence) {
        const ts = Number(sceneContext.timestamp) || 0;
        const scene = {
          sentence: String(sceneContext.sentence),
          url: buildTimestampedUrl(sceneContext.url || "", ts),
          timestamp: Math.round(ts * 10) / 10,
        };

        const alreadyPresent = entry.scenes.some(
          (s) =>
            s.sentence === scene.sentence &&
            Math.abs((Number(s.timestamp) || 0) - scene.timestamp) < 1
        );
        if (!alreadyPresent) {
          entry.scenes.push(scene);
          if (entry.scenes.length > MAX_SCENES) {
            entry.scenes = entry.scenes.slice(entry.scenes.length - MAX_SCENES);
          }
        }
      }
    }

    return entry;
  }

  function getDueWords(vocab, nowMs) {
    const now = typeof nowMs === "number" ? nowMs : Date.now();
    const due = [];
    for (const [lemma, entry] of Object.entries(vocab || {})) {
      if (!entry) continue;
      if (
        typeof entry.nextReviewAt === "number" &&
        entry.nextReviewAt > 0 &&
        entry.nextReviewAt <= now
      ) {
        due.push({ lemma, ...entry });
      }
    }
    due.sort((a, b) => a.nextReviewAt - b.nextReviewAt);
    return due;
  }

  class VocabTracker {
    constructor(storageAdapter) {
      this.storage = storageAdapter || null;
      this.vocab = {};
      this._saveQueue = Promise.resolve();
    }

    _getStorage() {
      if (this.storage) return this.storage;
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        return chrome.storage.local;
      }
      return null;
    }

    async load() {
      const store = this._getStorage();
      if (!store) return this.vocab;
      try {
        const data = await store.get(["vocab"]);
        this.vocab = data && data.vocab ? { ...data.vocab } : {};
      } catch (err) {
        console.error("[DeutschStream VocabTracker] Failed to load vocab:", err);
      }
      return this.vocab;
    }

    getVocab() {
      return this.vocab;
    }

    setVocab(vocab) {
      this.vocab = vocab ? { ...vocab } : {};
    }

    async recordWordsSeen(swappedItems, sceneContext) {
      if (!Array.isArray(swappedItems) || swappedItems.length === 0) return;
      const store = this._getStorage();

      this._saveQueue = this._saveQueue.then(async () => {
        if (store) {
          try {
            const data = await store.get(["vocab"]);
            if (data && data.vocab) {
              this.vocab = { ...data.vocab };
            }
          } catch (_) {}
        }

        let changed = false;
        for (const item of swappedItems) {
          const key = normalizeLemma(item.lemma);
          if (!key) continue;
          const existing = this.vocab[key] || createEmptyEntry(item);
          existing.timesSeen = (Number(existing.timesSeen) || 0) + 1;
          if (!existing.german) {
            existing.german =
              item.fullGerman ||
              (item.article && item.german ? `${item.article} ${item.german}` : item.german || "");
          }
          if (!existing.english && item.english) {
            existing.english = item.english;
          }

          // Store an initial scene if none exists yet so reviews have context
          if (
            sceneContext &&
            sceneContext.sentence &&
            (!existing.scenes || existing.scenes.length === 0)
          ) {
            const ts = Number(sceneContext.timestamp) || 0;
            existing.scenes = [
              {
                sentence: String(sceneContext.sentence),
                url: buildTimestampedUrl(sceneContext.url || "", ts),
                timestamp: Math.round(ts * 10) / 10,
              },
            ];
          }

          this.vocab[key] = existing;
          changed = true;
        }

        if (changed && store) {
          try {
            await store.set({ vocab: this.vocab });
          } catch (err) {
            console.error("[DeutschStream VocabTracker] Failed saving seen words:", err);
          }
        }
      });

      return this._saveQueue;
    }

    async recordQuizResult(lemma, isCorrect, sceneContext, wordMeta, nowMs) {
      const key = normalizeLemma(lemma);
      if (!key) return null;
      const store = this._getStorage();

      let updatedEntry = null;
      this._saveQueue = this._saveQueue.then(async () => {
        if (store) {
          try {
            const data = await store.get(["vocab"]);
            if (data && data.vocab) {
              this.vocab = { ...data.vocab };
            }
          } catch (_) {}
        }

        updatedEntry = computeNextVocabEntry(
          this.vocab[key],
          Boolean(isCorrect),
          sceneContext,
          wordMeta,
          nowMs
        );
        this.vocab[key] = updatedEntry;

        if (store) {
          try {
            await store.set({ vocab: this.vocab });
          } catch (err) {
            console.error("[DeutschStream VocabTracker] Failed saving quiz result:", err);
          }
        }

        if (
          typeof chrome !== "undefined" &&
          chrome.runtime &&
          typeof chrome.runtime.sendMessage === "function"
        ) {
          try {
            chrome.runtime
              .sendMessage({ type: "DEUTSCHSTREAM_UPDATE_BADGE" })
              .catch(() => {});
          } catch (_) {}
        }
      });

      await this._saveQueue;
      return updatedEntry;
    }
  }

  DS.VocabTracker = VocabTracker;
  DS.computeNextVocabEntry = computeNextVocabEntry;
  DS.getDueWords = getDueWords;
  DS.buildTimestampedUrl = buildTimestampedUrl;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      VocabTracker,
      computeNextVocabEntry,
      getDueWords,
      buildTimestampedUrl,
      DAY_MS,
    };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
