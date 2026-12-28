(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  class QuizModalController {
    constructor(options) {
      this.video = options.video;
      this.overlay = options.overlay;
      this.replacer = options.replacer;
      this.vocabTracker = options.vocabTracker;
      this.onQuizStart = options.onQuizStart || function () {};
      this.onQuizEnd = options.onQuizEnd || function () {};
      this.onVocabUpdated = options.onVocabUpdated || function () {};

      this.isOpen = false;
      this.isReplaying = false;
      this._backdrop = null;
      this._replayHandler = null;
      this._replaySafetyTimer = null;
      this._closeTimer = null;
      this._keyHandler = null;
      this._destroyed = false;
    }

    open(wordItem) {
      if (this._destroyed || this.isOpen || !wordItem || !this.overlay) {
        return;
      }

      const slot = this.overlay.getModalSlot();
      if (!slot) return;

      this.cancelReplay();
      this.isOpen = true;
      this.onQuizStart();

      const wasPlaying = this.video && !this.video.paused;
      if (this.video && !this.video.paused) {
        try {
          this.video.pause();
        } catch (_) {}
      }

      // Build 4-option multiple choice (1 correct English meaning + 3 distractors)
      const correctEnglish = wordItem.english || wordItem.originalEnglish || "";
      const distractors = this.replacer
        ? this.replacer.getDistractors(wordItem.lemma, 3).map((d) => d.english)
        : [];
      const uniqueChoices = [correctEnglish];
      for (const d of distractors) {
        if (d && !uniqueChoices.includes(d)) {
          uniqueChoices.push(d);
        }
      }
      const fallbackChoices = ["time", "house", "water", "book", "world", "friend"];
      for (const fb of fallbackChoices) {
        if (uniqueChoices.length >= 4) break;
        if (!uniqueChoices.includes(fb)) uniqueChoices.push(fb);
      }

      const options = shuffleArray(uniqueChoices.slice(0, 4));
      const displayLabel =
        wordItem.fullGerman ||
        (wordItem.article ? `${wordItem.article} ${wordItem.german}` : wordItem.german);

      const backdrop = document.createElement("div");
      backdrop.className = "ds-modal-backdrop";

      const card = document.createElement("div");
      card.className = "ds-modal-card";
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "true");

      const header = document.createElement("div");
      header.className = "ds-modal-header";

      const badge = document.createElement("span");
      badge.className = "ds-modal-badge";
      badge.textContent = "DeutschStream Quick Quiz";

      const skipBtn = document.createElement("button");
      skipBtn.type = "button";
      skipBtn.className = "ds-modal-skip";
      skipBtn.textContent = "Skip (Esc)";

      header.appendChild(badge);
      header.appendChild(skipBtn);

      const prompt = document.createElement("div");
      prompt.className = "ds-modal-prompt";
      prompt.textContent = "What does this German word mean?";

      const wordEl = document.createElement("div");
      wordEl.className = "ds-modal-word";
      wordEl.textContent = displayLabel;

      card.appendChild(header);
      card.appendChild(prompt);
      card.appendChild(wordEl);

      if (wordItem.sentence) {
        const sentenceEl = document.createElement("div");
        sentenceEl.className = "ds-modal-sentence";
        sentenceEl.textContent = `"${wordItem.sentence}"`;
        card.appendChild(sentenceEl);
      }

      const optionsGrid = document.createElement("div");
      optionsGrid.className = "ds-modal-options";

      const feedbackEl = document.createElement("div");
      feedbackEl.className = "ds-modal-feedback";

      let answered = false;
      const buttons = [];

      const handleAnswer = async (choice, clickedBtn) => {
        if (answered || this._destroyed) return;
        answered = true;

        const isCorrect =
          choice.toLowerCase() === correctEnglish.toLowerCase();

        buttons.forEach((btn) => {
          btn.disabled = true;
          if (btn.dataset.choice.toLowerCase() === correctEnglish.toLowerCase()) {
            btn.classList.add("ds-correct");
          }
        });

        const cue = wordItem.cue || {
          startTime: Math.max(0, (this.video ? this.video.currentTime : 0) - 3),
          endTime: this.video ? this.video.currentTime : 3,
          text: wordItem.originalSentence || wordItem.sentence || "",
        };

        const sceneContext = {
          sentence: wordItem.sentence || cue.text || "",
          url: global.location ? global.location.href : "",
          timestamp: Number(cue.startTime) || 0,
        };

        let updatedEntry = null;
        if (this.vocabTracker) {
          updatedEntry = await this.vocabTracker.recordQuizResult(
            wordItem.lemma,
            isCorrect,
            sceneContext,
            {
              german: wordItem.german,
              article: wordItem.article,
              fullGerman: displayLabel,
              english: correctEnglish,
            }
          );
          this.onVocabUpdated(this.vocabTracker.getVocab());
        }

        if (isCorrect) {
          const statusLabel = updatedEntry ? updatedEntry.status : "learning";
          feedbackEl.textContent = `Richtig! "${displayLabel}" = ${correctEnglish} (${statusLabel})`;
          feedbackEl.className = "ds-modal-feedback ds-correct";

          this._closeTimer = setTimeout(() => {
            this._closeModal();
            if (wasPlaying && this.video) {
              this.video.play().catch(() => {});
            }
            this.onQuizEnd({ isCorrect: true, replaying: false });
          }, 950);
        } else {
          if (clickedBtn) clickedBtn.classList.add("ds-wrong");
          feedbackEl.textContent = `Not quite — ${displayLabel} = "${correctEnglish}". Replaying at 0.7x...`;
          feedbackEl.className = "ds-modal-feedback ds-wrong";

          this._closeTimer = setTimeout(() => {
            this._closeModal();
            this._startSlowReplay(cue, displayLabel);
          }, 1400);
        }
      };

      options.forEach((opt, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ds-option-btn";
        btn.dataset.choice = opt;
        btn.textContent = opt;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          handleAnswer(opt, btn);
        });
        buttons.push(btn);
        optionsGrid.appendChild(btn);
      });

      skipBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (answered) return;
        answered = true;
        this._closeModal();
        if (wasPlaying && this.video) {
          this.video.play().catch(() => {});
        }
        this.onQuizEnd({ skipped: true });
      });

      // Prevent host player click/key events from hijacking the modal
      backdrop.addEventListener("click", (e) => e.stopPropagation());
      backdrop.addEventListener("mousedown", (e) => e.stopPropagation());

      this._keyHandler = (e) => {
        if (!this.isOpen) return;
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          skipBtn.click();
        } else if (e.key >= "1" && e.key <= "4") {
          const index = Number(e.key) - 1;
          if (buttons[index]) {
            e.preventDefault();
            buttons[index].click();
          }
        }
      };
      global.addEventListener("keydown", this._keyHandler, true);

      card.appendChild(optionsGrid);
      card.appendChild(feedbackEl);
      backdrop.appendChild(card);

      slot.replaceChildren(backdrop);
      this._backdrop = backdrop;
    }

    _closeModal() {
      if (this._closeTimer) {
        clearTimeout(this._closeTimer);
        this._closeTimer = null;
      }
      if (this._keyHandler) {
        global.removeEventListener("keydown", this._keyHandler, true);
        this._keyHandler = null;
      }
      if (this.overlay) {
        const slot = this.overlay.getModalSlot();
        if (slot) slot.replaceChildren();
      }
      this._backdrop = null;
      this.isOpen = false;
    }

    _startSlowReplay(cue, displayLabel) {
      if (this._destroyed || !this.video || !cue) {
        this.onQuizEnd({ isCorrect: false, replaying: false });
        return;
      }

      this.isReplaying = true;
      const startTime = Math.max(0, (Number(cue.startTime) || 0) - 0.5);
      const endTime =
        Number.isFinite(cue.endTime) && cue.endTime > startTime
          ? cue.endTime
          : startTime + 4;

      if (this.overlay) {
        this.overlay.showReplayBanner(
          `Slow Replay (0.7x) — ${displayLabel}`
        );
      }

      const finishReplay = () => {
        this.cancelReplay();
        this.onQuizEnd({ isCorrect: false, replaying: false });
      };

      this._replayHandler = () => {
        if (!this.video || !this.isReplaying) return;
        if (
          this.video.currentTime >= endTime ||
          this.video.currentTime < startTime - 1.5
        ) {
          finishReplay();
        }
      };

      try {
        this.video.currentTime = startTime;
        this.video.playbackRate = 0.7;
        this.video.addEventListener("timeupdate", this._replayHandler);
        this.video.play().catch(() => {});
      } catch (_) {
        finishReplay();
        return;
      }

      // Safety fallback in case cue endTime is abnormally long
      const maxReplayMs = Math.min(25000, Math.max(5000, ((endTime - startTime) / 0.7 + 2) * 1000));
      this._replaySafetyTimer = setTimeout(finishReplay, maxReplayMs);
    }

    cancelReplay() {
      if (this._replaySafetyTimer) {
        clearTimeout(this._replaySafetyTimer);
        this._replaySafetyTimer = null;
      }
      if (this.video && this._replayHandler) {
        this.video.removeEventListener("timeupdate", this._replayHandler);
        this._replayHandler = null;
      }
      if (this.isReplaying && this.video) {
        try {
          this.video.playbackRate = 1.0;
        } catch (_) {}
      }
      this.isReplaying = false;
      if (this.overlay) {
        this.overlay.hideReplayBanner();
      }
    }

    destroy() {
      this._destroyed = true;
      this.cancelReplay();
      this._closeModal();
    }
  }

  DS.QuizModalController = QuizModalController;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { QuizModalController };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
