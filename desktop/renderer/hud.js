(function () {
  "use strict";

  const DS = window.DeutschStream || {};
  const desktop = window.dsDesktop;

  // Virtual HTML5-video-like wrapper backed by SyncManager IPC
  // Allows reusing DeutschStream's exact QuizTimer & QuizModalController (including 0.7x slow replay!)
  class VirtualPlayerVideo {
    constructor() {
      this._currentTime = 0;
      this.duration = 0;
      this.paused = true;
      this.ended = false;
      this._playbackRate = 1.0;
      this._listeners = new Map();
    }

    get currentTime() {
      return this._currentTime;
    }

    set currentTime(sec) {
      const target = Math.max(0, Number(sec) || 0);
      this._currentTime = target;
      desktop.playerCommand("seek", target);
      this._emit("seeked");
    }

    get playbackRate() {
      return this._playbackRate;
    }

    set playbackRate(rate) {
      this._playbackRate = Number(rate) || 1.0;
      desktop.playerCommand("rate", this._playbackRate);
    }

    play() {
      this.paused = false;
      return desktop.playerCommand("play");
    }

    pause() {
      this.paused = true;
      return desktop.playerCommand("pause");
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      if (this._listeners.has(type)) this._listeners.get(type).delete(fn);
    }

    _emit(type) {
      const set = this._listeners.get(type);
      if (!set) return;
      for (const fn of set) {
        try {
          fn();
        } catch (_) {}
      }
    }

    applyRemoteState(state) {
      if (!state) return;
      this._currentTime = Number(state.time) || 0;
      this.duration = Number(state.duration) || this.duration;
      this.paused = Boolean(state.paused);
      this.ended = Boolean(state.ended);
      this._playbackRate = Number(state.rate) || 1.0;
      this._emit("timeupdate");
      if (state.ended) {
        this._emit("ended");
      }
    }
  }

  // Adapter matching SubtitleOverlay's minimal interface for QuizModal & SummaryModal
  class HudOverlayAdapter {
    constructor() {
      this.subtitleRegion = document.getElementById("subtitleRegion");
      this.subtitleBox = document.getElementById("subtitleBox");
      this.replayBanner = document.getElementById("replayBanner");
      this.modalSlot = document.getElementById("modalSlot");
    }

    renderTokens(tokens) {
      if (!tokens || tokens.length === 0) {
        this.clearCue();
        return;
      }

      const frag = document.createDocumentFragment();
      for (const tok of tokens) {
        if (tok.replaced) {
          const span = document.createElement("span");
          span.className = `ds-de-word ds-status-${tok.status || "new"}`;
          span.textContent = tok.text;

          const tooltip = document.createElement("span");
          tooltip.className = "ds-tooltip";

          const topRow = document.createElement("span");
          topRow.className = "ds-tooltip-row";

          const speakText = tok.fullGerman || tok.german || tok.text;

          const dePart = document.createElement("span");
          dePart.className = "ds-tooltip-de";
          dePart.textContent = speakText;

          const eqPart = document.createElement("span");
          eqPart.className = "ds-tooltip-eq";
          eqPart.textContent = "=";

          const enPart = document.createElement("span");
          enPart.className = "ds-tooltip-en";
          enPart.textContent = tok.english || tok.originalEnglish;

          const speakBtn = document.createElement("button");
          speakBtn.type = "button";
          speakBtn.className = "ds-speak-btn";
          speakBtn.textContent = "🔊";
          speakBtn.title = `Listen to ${speakText}`;
          speakBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (DS.Pronunciation) {
              speakBtn.classList.add("ds-speaking");
              DS.Pronunciation.speakGerman(speakText, {
                onEnd: () => speakBtn.classList.remove("ds-speaking"),
              });
            }
          });

          topRow.appendChild(dePart);
          topRow.appendChild(eqPart);
          topRow.appendChild(enPart);
          topRow.appendChild(speakBtn);

          if (tok.status && tok.status !== "new") {
            const meta = document.createElement("span");
            meta.className = "ds-tooltip-meta";
            meta.textContent = tok.status;
            topRow.appendChild(meta);
          }
          tooltip.appendChild(topRow);

          if (DS.Pronunciation) {
            const phonetic = DS.Pronunciation.toEnglishPronunciation(speakText);
            if (phonetic) {
              const phonEl = document.createElement("span");
              phonEl.className = "ds-tooltip-phonetic";
              phonEl.textContent = `Pronounce: "${phonetic}"`;
              tooltip.appendChild(phonEl);
            }
          }

          span.appendChild(tooltip);
          frag.appendChild(span);
        } else {
          frag.appendChild(document.createTextNode(tok.text));
        }
      }

      this.subtitleBox.replaceChildren(frag);
      this.subtitleRegion.classList.remove("ds-hidden");
    }

    clearCue() {
      this.subtitleBox.replaceChildren();
      this.subtitleRegion.classList.add("ds-hidden");
    }

    showReplayBanner(text) {
      this.replayBanner.textContent = text;
      this.replayBanner.classList.remove("ds-hidden");
    }

    hideReplayBanner() {
      this.replayBanner.textContent = "";
      this.replayBanner.classList.add("ds-hidden");
    }

    getModalSlot() {
      return this.modalSlot;
    }
  }

  // Storage adapter backed by ~/.deutschstream/vocab.json via Electron IPC
  const desktopStorageAdapter = {
    async get(keys) {
      const out = {};
      if (keys.includes("vocab")) {
        out.vocab = await desktop.getVocab();
      }
      return out;
    },
    async set(obj) {
      if (obj && obj.vocab) {
        await desktop.saveVocab(obj.vocab);
      }
    },
  };

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r < 10 ? "0" : ""}${r}`;
  }

  async function init() {
    const initData = await desktop.loadInit();
    let settings = initData.settings || {
      enabled: true,
      immersionPercent: 10,
      quizIntervalMinutes: 5,
      playerMode: "auto",
    };

    const overlay = new HudOverlayAdapter();
    const virtualVideo = new VirtualPlayerVideo();
    const srtAdapter = new DS.SrtVttAdapter();
    const replacer = new DS.ReplacerEngine(initData.dictionary || {}, initData.lemmaMap || {});
    const vocabTracker = new DS.VocabTracker(desktopStorageAdapter);
    vocabTracker.setVocab(initData.vocab || {});

    const sessionWords = new Map();
    let lastCueKey = "";
    let latestState = null;
    let subtitleOffset = 0;
    let summaryShownForTrack = false;
    let currentMediaName = "";
    let liveAudioActive = false;
    let liveAudioCue = null;
    let liveCueClearTimer = null;
    let liveCapturer = null;
    let liveUtteranceId = 0;
    const liveWordLocks = new Map();

    const controlBarAnchor = document.getElementById("controlBarAnchor");
    const controlBar = document.getElementById("controlBar");
    const expandChip = document.getElementById("expandChip");
    const chipSyncLabel = document.getElementById("chipSyncLabel");
    const syncPill = document.getElementById("syncPill");
    const modeSelect = document.getElementById("modeSelect");
    const loadSubBtn = document.getElementById("loadSubBtn");
    const liveAudioBtn = document.getElementById("liveAudioBtn");
    const immersionSlider = document.getElementById("immersionSlider");
    const sliderReadout = document.getElementById("sliderReadout");
    const quizSelect = document.getElementById("quizSelect");
    const playPauseBtn = document.getElementById("playPauseBtn");
    const seekBackBtn = document.getElementById("seekBackBtn");
    const seekFwdBtn = document.getElementById("seekFwdBtn");
    const offsetMinusBtn = document.getElementById("offsetMinusBtn");
    const offsetPlusBtn = document.getElementById("offsetPlusBtn");
    const timeReadout = document.getElementById("timeReadout");
    const syncBtn = document.getElementById("syncBtn");
    const summaryBtn = document.getElementById("summaryBtn");
    const configBtn = document.getElementById("configBtn");
    const collapseBtn = document.getElementById("collapseBtn");
    const quitBtn = document.getElementById("quitBtn");

    const configPanel = document.getElementById("configPanel");
    const vlcHostInput = document.getElementById("vlcHostInput");
    const vlcPortInput = document.getElementById("vlcPortInput");
    const vlcPassInput = document.getElementById("vlcPassInput");
    const mpvSocketInput = document.getElementById("mpvSocketInput");
    const saveConfigBtn = document.getElementById("saveConfigBtn");
    const closeConfigBtn = document.getElementById("closeConfigBtn");

    function hydrateControls() {
      modeSelect.value = settings.playerMode || "auto";
      const pct = Math.min(100, Math.max(1, Number(settings.immersionPercent) || 10));
      immersionSlider.value = String(pct);
      sliderReadout.textContent = `${pct}%`;
      quizSelect.value = String(settings.quizIntervalMinutes ?? 5);

      vlcHostInput.value = settings.vlcHost || "127.0.0.1";
      vlcPortInput.value = String(settings.vlcPort || 8080);
      vlcPassInput.value = settings.vlcPassword || "deutschstream";
      mpvSocketInput.value = settings.mpvSocketPath || "/tmp/mpvsocket";
    }
    hydrateControls();

    const summaryModal = new DS.VideoSummaryModal({
      video: virtualVideo,
      overlay,
      onOpen: () => {
        quizTimer.setSuspended(true);
        desktop.setInteractive(true);
      },
      onClose: () => {
        quizTimer.setSuspended(false);
        desktop.setInteractive(false);
      },
    });

    const quizModal = new DS.QuizModalController({
      video: virtualVideo,
      overlay,
      replacer,
      vocabTracker,
      onQuizStart: () => {
        quizTimer.setSuspended(true);
        desktop.setInteractive(true);
      },
      onQuizEnd: () => {
        quizTimer.setSuspended(false);
        desktop.setInteractive(false);
      },
      onVocabUpdated: () => renderCurrentCue(true),
    });

    function getActiveCue(t) {
      if (liveAudioActive && liveAudioCue) {
        return liveAudioCue;
      }
      const adjustedTime = Math.max(0, (Number(t) || 0) + subtitleOffset);
      // Prefer loaded/auto-extracted .srt/.vtt file; fall back to mpv's embedded live MKV subtitle cue!
      const fileCue = srtAdapter.getActiveCue(adjustedTime);
      if (fileCue) return fileCue;
      if (latestState && latestState.liveCue) return latestState.liveCue;
      return null;
    }

    const quizTimer = new DS.QuizTimer(virtualVideo, {
      intervalMinutes: settings.quizIntervalMinutes,
      getActiveCue,
      getRecentShownWords: () => replacer.getRecentShownWords(),
      getVocab: () => vocabTracker.getVocab(),
      onTriggerQuiz: (wordItem) => {
        if (settings.enabled && !summaryModal.isOpen) {
          quizModal.open(wordItem);
        }
      },
    });

    function openSummary() {
      if (quizModal.isOpen) return;
      virtualVideo.pause();
      const vocab = vocabTracker.getVocab();
      const words = Array.from(sessionWords.values()).map((w) => ({
        ...w,
        status: vocab[w.lemma] ? vocab[w.lemma].status : w.status || "new",
      }));
      summaryModal.open(words);
    }

    function recordSessionWords(swapped) {
      for (const item of swapped) {
        if (!item || !item.lemma) continue;
        const existing = sessionWords.get(item.lemma);
        if (existing) {
          existing.count += 1;
          existing.status = item.status || existing.status;
        } else {
          const fullGerman = item.fullGerman || item.german || item.displayGerman;
          sessionWords.set(item.lemma, {
            lemma: item.lemma,
            german: item.german,
            article: item.article,
            fullGerman,
            english: item.english || item.originalEnglish,
            phonetic: DS.Pronunciation
              ? DS.Pronunciation.toEnglishPronunciation(fullGerman)
              : "",
            pos: item.pos || "other",
            status: item.status || "new",
            count: 1,
          });
        }
      }
    }

    function renderCurrentCue(force) {
      if (!settings.enabled) {
        overlay.clearCue();
        lastCueKey = "";
        return;
      }

      const cue = getActiveCue(virtualVideo.currentTime);
      if (!cue || !cue.text) {
        if (lastCueKey !== "") {
          lastCueKey = "";
          overlay.clearCue();
        }
        return;
      }

      const cueKey = `${Math.round((cue.startTime || 0) * 10)}|${cue.text}`;
      const isNewCue = cueKey !== lastCueKey;
      if (!isNewCue && !force) return;
      lastCueKey = cueKey;

      // Skip vocab/summary recording on streaming partial updates until finalized
      const shouldRecord = isNewCue && !cue.isPartial;

      const result = replacer.processCue(cue.text, {
        immersionPercent: settings.immersionPercent,
        vocab: vocabTracker.getVocab(),
        cue,
        recordRecent: shouldRecord,
        streamingStable: Boolean(liveAudioActive),
        lockMap: liveAudioActive ? liveWordLocks : null,
      });

      overlay.renderTokens(result.tokens);

      if (shouldRecord && result.swapped.length > 0) {
        recordSessionWords(result.swapped);
        const trackable = result.swapped.filter((i) => i.pos !== "func");
        if (trackable.length > 0) {
          vocabTracker.recordWordsSeen(trackable, {
            sentence: result.hybridText,
            url: currentMediaName ? `local://${currentMediaName}` : "",
            timestamp: Number(cue.startTime) || Number(virtualVideo.currentTime) || 0,
          });
        }
      }
    }

    function loadSubtitlePayload(data) {
      if (!data) return;
      if (data.error) {
        overlay.showReplayBanner(data.error);
        setTimeout(() => overlay.hideReplayBanner(), 4500);
        return;
      }
      if (!data.content) return;
      const cues = srtAdapter.loadText(data.content);
      currentMediaName = data.fileName || "local-video";
      sessionWords.clear();
      replacer.clearRecent();
      lastCueKey = "";
      summaryShownForTrack = false;
      subtitleOffset = 0;

      const dur = srtAdapter.getDuration();
      desktop.playerCommand("manual-duration", dur);
      desktop.playerCommand("manual-filename", currentMediaName);
      const tag =
        data.source === "embedded-ffmpeg"
          ? "MKV Auto"
          : data.source === "sibling"
          ? "Auto Sub"
          : data.fileName.slice(0, 14);
      loadSubBtn.textContent = `${tag} (${cues.length})`;
      renderCurrentCue(true);
    }

    async function stopLiveAudio() {
      liveAudioActive = false;
      liveAudioCue = null;
      liveUtteranceId = 0;
      liveWordLocks.clear();
      if (liveCueClearTimer) {
        clearTimeout(liveCueClearTimer);
        liveCueClearTimer = null;
      }
      if (liveCapturer) {
        liveCapturer.stop();
        liveCapturer = null;
      }
      if (typeof desktop.stopAsr === "function") {
        desktop.stopAsr();
      }
      if (liveAudioBtn) {
        liveAudioBtn.textContent = "🎙 Live Audio";
        liveAudioBtn.classList.remove("ds-live-active");
      }
      overlay.hideReplayBanner();
      renderCurrentCue(true);
    }

    async function startLiveAudio() {
      if (!DS.LiveAudioCapturer || !desktop.startAsr) return;
      if (liveAudioBtn) {
        liveAudioBtn.textContent = "Loading ASR...";
        liveAudioBtn.classList.add("ds-live-active");
      }
      overlay.showReplayBanner("Starting Moonshine HD speech model (one-time ~274 MB)...");

      const initRes = await desktop.startAsr();
      if (!initRes || !initRes.ok) {
        overlay.showReplayBanner(
          (initRes && initRes.error) || "Streaming ASR unavailable — run npm install in desktop/"
        );
        setTimeout(() => overlay.hideReplayBanner(), 6000);
        await stopLiveAudio();
        return;
      }

      liveCapturer = new DS.LiveAudioCapturer({
        onStatus: (msg) => {
          overlay.showReplayBanner(`Live Audio: ${msg}`);
          setTimeout(() => {
            if (liveAudioActive) overlay.hideReplayBanner();
          }, 2600);
        },
        onLevel: (info) => {
          if (!liveAudioActive || !info) return;
          const prefix = info.captureKind === "mic" ? "MIC" : "LIVE";
          syncPill.textContent = info.hasAudio ? `${prefix} • 🔊` : `${prefix} • silent`;
          syncPill.className = info.hasAudio ? "ds-sync-pill connected" : "ds-sync-pill manual";
        },
        onAudioFrame: (pcmFloat32, sampleRate) => {
          if (!liveAudioActive) return;
          desktop.sendAsrFrame(pcmFloat32, sampleRate);
        },
      });

      try {
        await liveCapturer.start();
        liveAudioActive = true;
        currentMediaName = "Live Audio";
        if (liveAudioBtn) {
          liveAudioBtn.textContent = "⏹ Live Audio";
        }
        syncPill.textContent = "LIVE AUDIO";
        syncPill.className = "ds-sync-pill connected";
        chipSyncLabel.textContent = "LIVE";
      } catch (err) {
        overlay.showReplayBanner(
          `Audio capture failed: ${err && err.message ? err.message : "check OS audio permissions"}`
        );
        setTimeout(() => overlay.hideReplayBanner(), 5000);
        await stopLiveAudio();
      }
    }

    if (typeof desktop.onAsrProgress === "function") {
      desktop.onAsrProgress((info) => {
        if (!info || !info.message) return;
        if (info.status === "ready") {
          overlay.hideReplayBanner();
        } else {
          overlay.showReplayBanner(info.message);
        }
      });
    }

    if (typeof desktop.onAsrTranscript === "function") {
      desktop.onAsrTranscript((payload) => {
        if (!liveAudioActive || !payload || !payload.text) return;
        const incomingUtterance = Number(payload.utteranceId) || 0;
        if (incomingUtterance !== liveUtteranceId) {
          liveUtteranceId = incomingUtterance;
          liveWordLocks.clear();
        }
        // Keep subtitle box compact (~22 words max = 2 clean lines) during nonstop monologues
        let captionText = String(payload.text).trim();
        const words = captionText.split(/\s+/);
        if (words.length > 22) {
          captionText = words.slice(-22).join(" ");
        }
        const nowSec = virtualVideo.currentTime || Date.now() / 1000;
        liveAudioCue = {
          startTime: nowSec,
          endTime: nowSec + 6,
          text: captionText,
          isPartial: !payload.isFinal,
        };
        renderCurrentCue(true);
        if (liveCueClearTimer) clearTimeout(liveCueClearTimer);
        liveCueClearTimer = setTimeout(() => {
          if (liveAudioActive) {
            liveAudioCue = null;
            liveWordLocks.clear();
            overlay.clearCue();
          }
        }, 6500);
      });
    }

    // Smart Click-Through Hover Detection (deduped so zero redundant IPC on mousemove)
    let lastInteractiveSent = false;
    let moveRafPending = false;
    let lastMoveTarget = null;

    function pushInteractive(next) {
      const val = Boolean(next);
      if (val === lastInteractiveSent) return;
      lastInteractiveSent = val;
      desktop.setInteractive(val);
    }

    document.addEventListener("mousemove", (e) => {
      lastMoveTarget = e.target;
      if (moveRafPending) return;
      moveRafPending = true;
      requestAnimationFrame(() => {
        moveRafPending = false;
        if (quizModal.isOpen || summaryModal.isOpen || !configPanel.classList.contains("ds-hidden")) {
          pushInteractive(true);
          return;
        }
        const target = lastMoveTarget;
        const overInteractive =
          target &&
          typeof target.closest === "function" &&
          Boolean(target.closest(".ds-interactive, .ds-de-word, .ds-tooltip, .ds-modal-backdrop"));
        pushInteractive(overInteractive);
      });
    }, { passive: true });

    // Player state stream from SyncManager
    desktop.onPlayerState((state) => {
      latestState = state;
      if (state.filename && state.filename !== currentMediaName && state.player !== "manual") {
        currentMediaName = state.filename;
      }

      if (liveAudioActive) {
        syncPill.textContent = "LIVE AUDIO";
        syncPill.className = "ds-sync-pill connected";
        chipSyncLabel.textContent = "LIVE";
      } else if (state.player === "vlc" && state.connected) {
        syncPill.textContent = "VLC";
        syncPill.className = "ds-sync-pill connected";
        chipSyncLabel.textContent = "VLC";
      } else if (state.player === "mpv" && state.connected) {
        syncPill.textContent = state.liveCue ? "mpv (live subs)" : "mpv";
        syncPill.className = "ds-sync-pill connected";
        chipSyncLabel.textContent = "mpv";
      } else {
        syncPill.textContent = state.player === "manual" ? "Manual" : `${state.player} (waiting)`;
        syncPill.className = "ds-sync-pill manual";
        chipSyncLabel.textContent = "Manual";
      }

      playPauseBtn.textContent = state.paused ? "▶" : "⏸";
      timeReadout.textContent = formatTime(state.time);

      virtualVideo.applyRemoteState(state);
      renderCurrentCue(false);

      if (state.ended && !summaryShownForTrack && sessionWords.size > 0) {
        summaryShownForTrack = true;
        openSummary();
      }
    });

    let syncFeedbackTimer = null;
    function flashSyncButton(wordCount) {
      if (!syncBtn) return;
      syncBtn.textContent = `✓ ${wordCount}`;
      syncBtn.classList.add("ds-synced");
      if (syncFeedbackTimer) clearTimeout(syncFeedbackTimer);
      syncFeedbackTimer = setTimeout(() => {
        syncBtn.textContent = "↻ Sync";
        syncBtn.classList.remove("ds-synced");
      }, 2500);
    }

    desktop.onVocabUpdated((vocab) => {
      vocabTracker.setVocab(vocab || {});
      renderCurrentCue(true);
    });

    if (typeof desktop.onSyncStatus === "function") {
      desktop.onSyncStatus((meta) => {
        flashSyncButton((meta && meta.wordCount) || Object.keys(vocabTracker.getVocab()).length);
      });
    }

    desktop.onSubtitleLoaded(loadSubtitlePayload);

    desktop.onToggleBar(() => {
      const hidden = controlBarAnchor.classList.toggle("ds-hidden");
      expandChip.classList.toggle("ds-hidden", !hidden);
    });

    desktop.onOpenSummary(() => openSummary());

    desktop.onToggleManualPlay(() => {
      if (virtualVideo.paused) virtualVideo.play();
      else virtualVideo.pause();
    });

    // UI Controls
    modeSelect.addEventListener("change", async () => {
      modeSelect.blur();
      settings = await desktop.saveSettings({ playerMode: modeSelect.value });
    });

    loadSubBtn.addEventListener("click", async () => {
      const picked = await desktop.pickSubtitle();
      if (picked) loadSubtitlePayload(picked);
    });

    if (liveAudioBtn) {
      liveAudioBtn.addEventListener("click", async () => {
        if (liveAudioActive) {
          await stopLiveAudio();
        } else {
          await startLiveAudio();
        }
      });
    }

    immersionSlider.addEventListener("input", async () => {
      const pct = Number(immersionSlider.value);
      sliderReadout.textContent = `${pct}%`;
      settings.immersionPercent = pct;
      liveWordLocks.clear();
      renderCurrentCue(true);
      await desktop.saveSettings({ immersionPercent: pct });
    });

    immersionSlider.addEventListener("change", () => {
      immersionSlider.blur();
    });

    quizSelect.addEventListener("change", async () => {
      quizSelect.blur();
      const mins = Number(quizSelect.value);
      settings.quizIntervalMinutes = mins;
      quizTimer.setIntervalMinutes(mins);
      await desktop.saveSettings({ quizIntervalMinutes: mins });
    });

    playPauseBtn.addEventListener("click", () => {
      if (virtualVideo.paused) virtualVideo.play();
      else virtualVideo.pause();
    });

    seekBackBtn.addEventListener("click", () => {
      virtualVideo.currentTime = Math.max(0, virtualVideo.currentTime - 5);
    });

    seekFwdBtn.addEventListener("click", () => {
      virtualVideo.currentTime = virtualVideo.currentTime + 5;
    });

    offsetMinusBtn.addEventListener("click", () => {
      subtitleOffset = Math.round((subtitleOffset - 0.5) * 10) / 10;
      renderCurrentCue(true);
    });

    offsetPlusBtn.addEventListener("click", () => {
      subtitleOffset = Math.round((subtitleOffset + 0.5) * 10) / 10;
      renderCurrentCue(true);
    });

    if (syncBtn) {
      syncBtn.addEventListener("click", async () => {
        syncBtn.textContent = "Syncing...";
        try {
          const res = await desktop.syncNow();
          if (res && res.vocab) {
            vocabTracker.setVocab(res.vocab);
            renderCurrentCue(true);
          }
          flashSyncButton((res && res.wordCount) || Object.keys(vocabTracker.getVocab()).length);
        } catch (_) {
          syncBtn.textContent = "↻ Sync";
        }
      });
    }

    summaryBtn.addEventListener("click", () => openSummary());

    configBtn.addEventListener("click", () => {
      configPanel.classList.toggle("ds-hidden");
    });

    closeConfigBtn.addEventListener("click", () => {
      configPanel.classList.add("ds-hidden");
    });

    saveConfigBtn.addEventListener("click", async () => {
      settings = await desktop.saveSettings({
        vlcHost: vlcHostInput.value.trim() || "127.0.0.1",
        vlcPort: Number(vlcPortInput.value) || 8080,
        vlcPassword: vlcPassInput.value,
        mpvSocketPath: mpvSocketInput.value.trim() || "/tmp/mpvsocket",
      });
      configPanel.classList.add("ds-hidden");
    });

    collapseBtn.addEventListener("click", () => {
      controlBarAnchor.classList.add("ds-hidden");
      expandChip.classList.remove("ds-hidden");
    });

    expandChip.addEventListener("click", () => {
      controlBarAnchor.classList.remove("ds-hidden");
      expandChip.classList.add("ds-hidden");
    });

    quitBtn.addEventListener("click", () => desktop.quit());
  }

  document.addEventListener("DOMContentLoaded", init);
})();
