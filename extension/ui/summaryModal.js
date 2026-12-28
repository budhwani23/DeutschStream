(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  class VideoSummaryModal {
    constructor(options) {
      this.overlay = options.overlay;
      this.video = options.video;
      this.onOpen = options.onOpen || function () {};
      this.onClose = options.onClose || function () {};

      this.isOpen = false;
      this._backdrop = null;
      this._keyHandler = null;
      this._playAllActive = false;
      this._playAllTimer = null;
      this._destroyed = false;
    }

    open(wordsList) {
      if (this._destroyed || !this.overlay) return;
      const slot = this.overlay.getModalSlot();
      if (!slot) return;

      this.close();
      this.isOpen = true;
      this.onOpen();

      const items = Array.isArray(wordsList) ? wordsList.slice() : [];
      // Put meaningful vocabulary first, then function words; within each group sort by count desc
      items.sort((a, b) => {
        const aFunc = a.pos === "func" ? 1 : 0;
        const bFunc = b.pos === "func" ? 1 : 0;
        if (aFunc !== bFunc) return aFunc - bFunc;
        return (b.count || 1) - (a.count || 1);
      });

      const backdrop = document.createElement("div");
      backdrop.className = "ds-modal-backdrop";

      const card = document.createElement("div");
      card.className = "ds-summary-card";
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "true");
      card.setAttribute("aria-label", "Video German Vocabulary Summary");

      // Header
      const header = document.createElement("div");
      header.className = "ds-summary-header";

      const titleWrap = document.createElement("div");
      const title = document.createElement("h2");
      title.className = "ds-summary-title";
      title.textContent = "Video German Word Summary";

      const sub = document.createElement("div");
      sub.className = "ds-summary-sub";
      sub.textContent =
        items.length > 0
          ? `${items.length} German ${items.length === 1 ? "word" : "words"} shown in this video — click 🔊 to hear pronunciation`
          : "No German words were swapped in this video yet.";

      titleWrap.appendChild(title);
      titleWrap.appendChild(sub);

      const headerActions = document.createElement("div");
      headerActions.className = "ds-summary-header-actions";

      const playAllBtn = document.createElement("button");
      playAllBtn.type = "button";
      playAllBtn.className = "ds-summary-playall";
      playAllBtn.textContent = "🔊 Listen All";
      if (items.length === 0) {
        playAllBtn.style.display = "none";
      }

      const closeTopBtn = document.createElement("button");
      closeTopBtn.type = "button";
      closeTopBtn.className = "ds-modal-skip";
      closeTopBtn.textContent = "Close (Esc)";

      headerActions.appendChild(playAllBtn);
      headerActions.appendChild(closeTopBtn);
      header.appendChild(titleWrap);
      header.appendChild(headerActions);

      // Word list
      const listEl = document.createElement("div");
      listEl.className = "ds-summary-list";

      const rowSpeakButtons = [];

      if (items.length === 0) {
        const empty = document.createElement("div");
        empty.className = "ds-summary-empty";
        empty.textContent =
          "Play the video with captions enabled and DeutschStream active to collect German words here.";
        listEl.appendChild(empty);
      } else {
        for (const item of items) {
          const speakText = item.fullGerman || item.german || item.lemma;
          const phonetic =
            item.phonetic ||
            (DS.Pronunciation && DS.Pronunciation.toEnglishPronunciation
              ? DS.Pronunciation.toEnglishPronunciation(speakText)
              : "");

          const row = document.createElement("div");
          row.className = "ds-summary-row";

          const col = document.createElement("div");
          col.className = "ds-summary-word-col";

          const topLine = document.createElement("div");
          topLine.className = "ds-summary-top-line";

          const deSpan = document.createElement("span");
          deSpan.className = "ds-summary-de";
          deSpan.textContent = speakText;

          const eqSpan = document.createElement("span");
          eqSpan.className = "ds-tooltip-eq";
          eqSpan.textContent = "=";

          const enSpan = document.createElement("span");
          enSpan.className = "ds-summary-en";
          enSpan.textContent = item.english || "";

          topLine.appendChild(deSpan);
          topLine.appendChild(eqSpan);
          topLine.appendChild(enSpan);

          if (item.count && item.count > 1) {
            const cnt = document.createElement("span");
            cnt.className = "ds-summary-count";
            cnt.textContent = `${item.count}×`;
            topLine.appendChild(cnt);
          }

          if (item.status && item.status !== "new") {
            const statusPill = document.createElement("span");
            statusPill.className = "ds-tooltip-meta";
            statusPill.textContent = item.status;
            topLine.appendChild(statusPill);
          }

          col.appendChild(topLine);

          if (phonetic) {
            const phonLine = document.createElement("div");
            phonLine.className = "ds-summary-phonetic";
            phonLine.appendChild(document.createTextNode("Pronunciation: "));
            const code = document.createElement("code");
            code.textContent = phonetic;
            phonLine.appendChild(code);
            col.appendChild(phonLine);
          }

          const speakBtn = document.createElement("button");
          speakBtn.type = "button";
          speakBtn.className = "ds-speak-btn";
          speakBtn.title = `Listen to ${speakText}`;
          speakBtn.setAttribute("aria-label", `Pronounce ${speakText}`);
          speakBtn.textContent = "🔊";
          speakBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            this._stopPlayAll(playAllBtn);
            this._speakSingle(speakText, speakBtn);
          });

          rowSpeakButtons.push({ text: speakText, btn: speakBtn, row });
          row.appendChild(col);
          row.appendChild(speakBtn);
          listEl.appendChild(row);
        }
      }

      // Play All sequential pronunciation controller
      playAllBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this._playAllActive) {
          this._stopPlayAll(playAllBtn);
          return;
        }
        this._startPlayAll(rowSpeakButtons, playAllBtn);
      });

      // Footer
      const footer = document.createElement("div");
      footer.className = "ds-summary-footer";

      const openLessonBtn = document.createElement("button");
      openLessonBtn.type = "button";
      openLessonBtn.className = "ds-summary-lesson-btn";
      openLessonBtn.textContent = "Open Daily Lesson";
      openLessonBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
          chrome.runtime.sendMessage({ type: "DEUTSCHSTREAM_OPEN_LESSON" }).catch(() => {});
        }
      });

      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "ds-modal-skip";
      doneBtn.textContent = "Done";

      footer.appendChild(openLessonBtn);
      footer.appendChild(doneBtn);

      const handleClose = (e) => {
        if (e) e.stopPropagation();
        this.close();
      };
      closeTopBtn.addEventListener("click", handleClose);
      doneBtn.addEventListener("click", handleClose);

      // Isolate modal interactions from YouTube/host player
      backdrop.addEventListener("click", (e) => {
        e.stopPropagation();
        if (e.target === backdrop) this.close();
      });
      backdrop.addEventListener("mousedown", (e) => e.stopPropagation());
      backdrop.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });

      this._keyHandler = (e) => {
        if (!this.isOpen) return;
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          this.close();
        }
      };
      global.addEventListener("keydown", this._keyHandler, true);

      card.appendChild(header);
      card.appendChild(listEl);
      card.appendChild(footer);
      backdrop.appendChild(card);

      slot.replaceChildren(backdrop);
      this._backdrop = backdrop;
    }

    _speakSingle(text, btn, onFinished) {
      if (!DS.Pronunciation || typeof DS.Pronunciation.speakGerman !== "function") {
        if (onFinished) onFinished();
        return;
      }
      if (btn) btn.classList.add("ds-speaking");
      const started = DS.Pronunciation.speakGerman(text, {
        onEnd: () => {
          if (btn) btn.classList.remove("ds-speaking");
          if (onFinished) onFinished();
        },
      });
      if (!started) {
        if (btn) btn.classList.remove("ds-speaking");
        if (onFinished) onFinished();
      }
    }

    _startPlayAll(entries, playAllBtn) {
      this._playAllActive = true;
      playAllBtn.textContent = "⏹ Stop";

      const speakNext = (index) => {
        if (!this._playAllActive || this._destroyed || index >= entries.length) {
          this._stopPlayAll(playAllBtn);
          return;
        }
        const entry = entries[index];
        if (entry.row && entry.row.scrollIntoView) {
          entry.row.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
        this._speakSingle(entry.text, entry.btn, () => {
          if (!this._playAllActive) return;
          this._playAllTimer = setTimeout(() => speakNext(index + 1), 350);
        });
      };

      speakNext(0);
    }

    _stopPlayAll(playAllBtn) {
      this._playAllActive = false;
      if (this._playAllTimer) {
        clearTimeout(this._playAllTimer);
        this._playAllTimer = null;
      }
      if (typeof global.speechSynthesis !== "undefined") {
        try {
          global.speechSynthesis.cancel();
        } catch (_) {}
      }
      if (playAllBtn) {
        playAllBtn.textContent = "🔊 Listen All";
      }
    }

    close() {
      this._stopPlayAll(null);
      if (this._keyHandler) {
        global.removeEventListener("keydown", this._keyHandler, true);
        this._keyHandler = null;
      }
      if (this.overlay) {
        const slot = this.overlay.getModalSlot();
        if (slot && this._backdrop && slot.contains(this._backdrop)) {
          slot.replaceChildren();
        }
      }
      this._backdrop = null;
      const wasOpen = this.isOpen;
      this.isOpen = false;
      if (wasOpen) {
        this.onClose();
      }
    }

    destroy() {
      this._destroyed = true;
      this.close();
    }
  }

  DS.VideoSummaryModal = VideoSummaryModal;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { VideoSummaryModal };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
