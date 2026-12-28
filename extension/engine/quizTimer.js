(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  // Set to e.g. 15 during development to trigger a quiz every 15 seconds of active playback.
  const DEBUG_QUIZ_SECONDS = null;

  /**
   * Select the highest-priority quiz candidate from recentShownWords:
   * (1) Due learning words
   * (2) Newly swapped "new" words
   * (3) Known / mastered retention check (or remaining learning words)
   */
  function selectQuizWord(recentShownWords, vocab, nowMs) {
    if (!Array.isArray(recentShownWords) || recentShownWords.length === 0) {
      return null;
    }
    const now = typeof nowMs === "number" ? nowMs : Date.now();
    const v = vocab || {};

    const dueLearning = [];
    const newWords = [];
    const knownWords = [];
    const otherLearning = [];

    for (const item of recentShownWords) {
      if (!item || !item.lemma) continue;
      const entry = v[item.lemma];
      const status = entry ? entry.status : "new";

      if (
        status === "learning" &&
        entry &&
        typeof entry.nextReviewAt === "number" &&
        entry.nextReviewAt > 0 &&
        entry.nextReviewAt <= now
      ) {
        dueLearning.push(item);
      } else if (!entry || status === "new") {
        newWords.push(item);
      } else if (status === "known" || status === "mastered") {
        knownWords.push(item);
      } else {
        otherLearning.push(item);
      }
    }

    // Prefer most recently shown within highest-priority bucket
    const pickLatest = (arr) =>
      arr.slice().sort((a, b) => (b.shownAt || 0) - (a.shownAt || 0))[0];

    if (dueLearning.length > 0) return pickLatest(dueLearning);
    if (newWords.length > 0) return pickLatest(newWords);
    if (knownWords.length > 0) return pickLatest(knownWords);
    if (otherLearning.length > 0) return pickLatest(otherLearning);
    return null;
  }

  class QuizTimer {
    constructor(video, options) {
      this.video = video;
      this.options = options || {};
      this.intervalMinutes = Number(this.options.intervalMinutes ?? 5);
      this.debugSeconds =
        this.options.debugSeconds !== undefined
          ? this.options.debugSeconds
          : DEBUG_QUIZ_SECONDS;
      this.getActiveCue = this.options.getActiveCue || (() => null);
      this.getRecentShownWords = this.options.getRecentShownWords || (() => []);
      this.getVocab = this.options.getVocab || (() => ({}));
      this.onTriggerQuiz = this.options.onTriggerQuiz || (() => {});

      this.elapsedSeconds = 0;
      this.lastVideoTime = null;
      this.pendingTrigger = false;
      this.pendingCueEndTime = null;
      this.pendingStartedAt = 0;
      this.suspended = false;
      this.enabled = true;
      this._destroyed = false;

      this._onTimeUpdate = this._handleTimeUpdate.bind(this);
      this._onSeeked = this._handleSeeked.bind(this);

      if (this.video && typeof this.video.addEventListener === "function") {
        this.video.addEventListener("timeupdate", this._onTimeUpdate);
        this.video.addEventListener("seeked", this._onSeeked);
      }
    }

    getTargetSeconds() {
      if (typeof this.debugSeconds === "number" && this.debugSeconds > 0) {
        return this.debugSeconds;
      }
      if (!this.intervalMinutes || this.intervalMinutes <= 0) {
        return Infinity;
      }
      return this.intervalMinutes * 60;
    }

    setIntervalMinutes(minutes) {
      this.intervalMinutes = Number(minutes) || 0;
      if (this.intervalMinutes <= 0 && !this.debugSeconds) {
        this.pendingTrigger = false;
        this.pendingCueEndTime = null;
      }
    }

    setEnabled(enabled) {
      this.enabled = Boolean(enabled);
      if (!this.enabled) {
        this.lastVideoTime = null;
        this.pendingTrigger = false;
        this.pendingCueEndTime = null;
      }
    }

    setSuspended(suspended) {
      this.suspended = Boolean(suspended);
      if (this.suspended) {
        this.lastVideoTime = null;
      }
    }

    reset() {
      this.elapsedSeconds = 0;
      this.lastVideoTime = null;
      this.pendingTrigger = false;
      this.pendingCueEndTime = null;
      this.pendingStartedAt = 0;
    }

    _handleSeeked() {
      if (this.video) {
        this.lastVideoTime = Number(this.video.currentTime);
      }
    }

    _handleTimeUpdate() {
      if (this._destroyed || !this.enabled || this.suspended || !this.video) {
        return;
      }
      if (this.video.paused || this.video.ended) {
        this.lastVideoTime = null;
        return;
      }

      const targetSeconds = this.getTargetSeconds();
      if (!Number.isFinite(targetSeconds)) {
        return;
      }

      const nowTime = Number(this.video.currentTime);
      if (!Number.isFinite(nowTime)) return;

      if (this.lastVideoTime !== null) {
        const dt = nowTime - this.lastVideoTime;
        // Count only forward active playback ticks (ignore seeks/jumps)
        if (dt > 0 && dt <= 2.5) {
          this.elapsedSeconds += dt;
        }
      }
      this.lastVideoTime = nowTime;

      if (!this.pendingTrigger && this.elapsedSeconds >= targetSeconds) {
        const recent = this.getRecentShownWords();
        if (!recent || recent.length === 0) {
          // Wait until at least one German word has been displayed
          return;
        }
        this.pendingTrigger = true;
        this.pendingStartedAt = Date.now();
        const activeCue = this.getActiveCue(nowTime);
        this.pendingCueEndTime =
          activeCue && Number.isFinite(activeCue.endTime)
            ? activeCue.endTime
            : nowTime;
      }

      if (this.pendingTrigger) {
        const cueFinished =
          this.pendingCueEndTime === null ||
          nowTime >= this.pendingCueEndTime - 0.1 ||
          Date.now() - this.pendingStartedAt > 6000;

        if (cueFinished) {
          const candidate = selectQuizWord(
            this.getRecentShownWords(),
            this.getVocab()
          );
          if (candidate) {
            this.reset();
            this.onTriggerQuiz(candidate);
          } else {
            this.pendingTrigger = false;
            this.pendingCueEndTime = null;
          }
        }
      }
    }

    destroy() {
      this._destroyed = true;
      if (this.video && typeof this.video.removeEventListener === "function") {
        this.video.removeEventListener("timeupdate", this._onTimeUpdate);
        this.video.removeEventListener("seeked", this._onSeeked);
      }
      this.reset();
    }
  }

  QuizTimer.DEBUG_QUIZ_SECONDS = DEBUG_QUIZ_SECONDS;
  QuizTimer.selectQuizWord = selectQuizWord;

  DS.QuizTimer = QuizTimer;
  DS.DEBUG_QUIZ_SECONDS = DEBUG_QUIZ_SECONDS;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { QuizTimer, selectQuizWord, DEBUG_QUIZ_SECONDS };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
