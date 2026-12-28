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
    let liveAudioStarting = false;
    let liveAudioCue = null;
    let liveCueClearTimer = null;
    let liveCapturer = null;
    const liveLockedLemmas = new Set();
    const liveChunker = DS.LiveCaptionChunker
      ? new DS.LiveCaptionChunker({ maxWordsPerView: 7 })
      : null;

    // Caption history ring buffer so users can step backward (◀ / ▶) when paused to inspect earlier words
    const MAX_CAPTION_HISTORY = 60;
    const captionHistory = []; // Array<{ key, text, tokens }>
    let historyViewIndex = -1; // -1 = live/latest; >=0 = browsing saved history index
    let currentLiveHistoryIdx = -1;

    const prevCueBtn = document.getElementById("prevCueBtn");
    const nextCueBtn = document.getElementById("nextCueBtn");
    const historyIndicator = document.getElementById("historyIndicator");
    const historyPosText = document.getElementById("historyPosText");
    const backToLiveBtn = document.getElementById("backToLiveBtn");

    function updateHistoryNavUi() {
      const total = captionHistory.length;
      const inHistory = historyViewIndex >= 0 && historyViewIndex < total;
      const activeIdx = inHistory ? historyViewIndex : total - 1;

      if (prevCueBtn) {
        prevCueBtn.disabled = total <= 1 || activeIdx <= 0;
      }
      if (nextCueBtn) {
        nextCueBtn.disabled = !inHistory;
      }
      if (historyIndicator && historyPosText) {
        if (inHistory) {
          const stepsBack = total - 1 - historyViewIndex;
          historyPosText.textContent = `History: ${historyViewIndex + 1} / ${total} (-${stepsBack})`;
          historyIndicator.classList.remove("ds-hidden");
        } else {
          historyIndicator.classList.add("ds-hidden");
        }
      }
    }

    function recordCaptionHistory(key, text, tokens, replaceLatest) {
      if (!text || !Array.isArray(tokens) || tokens.length === 0) return;
      const entry = { key, text, tokens };

      if (replaceLatest && currentLiveHistoryIdx >= 0 && currentLiveHistoryIdx < captionHistory.length) {
        captionHistory[currentLiveHistoryIdx] = entry;
      } else {
        const last = captionHistory[captionHistory.length - 1];
        if (last && last.text === text) {
          captionHistory[captionHistory.length - 1] = entry;
          currentLiveHistoryIdx = captionHistory.length - 1;
        } else {
          captionHistory.push(entry);
          if (captionHistory.length > MAX_CAPTION_HISTORY) {
            captionHistory.shift();
            if (historyViewIndex > 0) historyViewIndex -= 1;
            else if (historyViewIndex === 0) historyViewIndex = 0;
          }
          currentLiveHistoryIdx = captionHistory.length - 1;
        }
      }
      updateHistoryNavUi();
    }

    function showHistoryEntry(idx) {
      if (captionHistory.length === 0) return;
      const clamped = Math.max(0, Math.min(captionHistory.length - 1, idx));
      if (clamped >= captionHistory.length - 1) {
        historyViewIndex = -1;
        const latest = captionHistory[captionHistory.length - 1];
        if (latest) overlay.renderTokens(latest.tokens);
      } else {
        historyViewIndex = clamped;
        overlay.renderTokens(captionHistory[clamped].tokens);
      }
      updateHistoryNavUi();
    }

    function stepHistory(delta) {
      if (captionHistory.length === 0) return;
      const curIdx = historyViewIndex >= 0 ? historyViewIndex : captionHistory.length - 1;
      showHistoryEntry(curIdx + delta);
    }

    function clearCaptionHistory() {
      captionHistory.length = 0;
      historyViewIndex = -1;
      currentLiveHistoryIdx = -1;
      updateHistoryNavUi();
    }
    updateHistoryNavUi();

    const controlBarAnchor = document.getElementById("controlBarAnchor");
    const controlBar = document.getElementById("controlBar");
    const expandChip = document.getElementById("expandChip");
    const chipSyncLabel = document.getElementById("chipSyncLabel");
    const syncPill = document.getElementById("syncPill");
    const modeSelect = document.getElementById("modeSelect");
    const loadSubBtn = document.getElementById("loadSubBtn");
    const fetchSubBtn = document.getElementById("fetchSubBtn");
    const liveAudioBtn = document.getElementById("liveAudioBtn");
    const asrPresetSelect = document.getElementById("asrPresetSelect");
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
    const keysBtn = document.getElementById("keysBtn");
    const configBtn = document.getElementById("configBtn");
    const collapseBtn = document.getElementById("collapseBtn");
    const quitBtn = document.getElementById("quitBtn");

    const fetchSubPanel = document.getElementById("fetchSubPanel");
    const fetchSubQuery = document.getElementById("fetchSubQuery");
    const fetchSubSearchBtn = document.getElementById("fetchSubSearchBtn");
    const fetchSubStatus = document.getElementById("fetchSubStatus");
    const fetchSubResults = document.getElementById("fetchSubResults");
    const fetchSubKeysBtn = document.getElementById("fetchSubKeysBtn");
    const closeFetchSubBtn = document.getElementById("closeFetchSubBtn");

    const apiKeysPanel = document.getElementById("apiKeysPanel");
    const quickDgKeyInput = document.getElementById("quickDgKeyInput");
    const quickDgModelInput = document.getElementById("quickDgModelInput");
    const quickDgRegionInput = document.getElementById("quickDgRegionInput");
    const toggleDgKeyBtn = document.getElementById("toggleDgKeyBtn");
    const pasteDgKeyBtn = document.getElementById("pasteDgKeyBtn");
    const dgKeyBadge = document.getElementById("dgKeyBadge");
    const quickOsKeyInput = document.getElementById("quickOsKeyInput");
    const toggleOsKeyBtn = document.getElementById("toggleOsKeyBtn");
    const pasteOsKeyBtn = document.getElementById("pasteOsKeyBtn");
    const osKeyBadge = document.getElementById("osKeyBadge");
    const saveKeysBtn = document.getElementById("saveKeysBtn");
    const closeKeysBtn = document.getElementById("closeKeysBtn");

    const configPanel = document.getElementById("configPanel");
    const beamWidthInput = document.getElementById("beamWidthInput");
    const enablePunctInput = document.getElementById("enablePunctInput");
    const hotwordsInput = document.getElementById("hotwordsInput");
    const deepgramKeyInput = document.getElementById("deepgramKeyInput");
    const deepgramModelInput = document.getElementById("deepgramModelInput");
    const openSubsKeyInput = document.getElementById("openSubsKeyInput");
    const vlcHostInput = document.getElementById("vlcHostInput");
    const vlcPortInput = document.getElementById("vlcPortInput");
    const vlcPassInput = document.getElementById("vlcPassInput");
    const kodiHostInput = document.getElementById("kodiHostInput");
    const kodiPortInput = document.getElementById("kodiPortInput");
    const kodiUserInput = document.getElementById("kodiUserInput");
    const kodiPassInput = document.getElementById("kodiPassInput");
    const mpvSocketInput = document.getElementById("mpvSocketInput");
    const saveConfigBtn = document.getElementById("saveConfigBtn");
    const closeConfigBtn = document.getElementById("closeConfigBtn");

    let activeAsrProviderLabel = "";

    function syncKeyBadges() {
      const hasDg = Boolean(settings.deepgramApiKey && settings.deepgramApiKey.trim());
      const hasOs = Boolean(settings.openSubtitlesApiKey && settings.openSubtitlesApiKey.trim());
      if (dgKeyBadge) {
        dgKeyBadge.textContent = hasDg ? "✓ Saved" : "Not set";
        dgKeyBadge.classList.toggle("saved", hasDg);
      }
      if (osKeyBadge) {
        osKeyBadge.textContent = hasOs ? "✓ Saved" : "Not set";
        osKeyBadge.classList.toggle("saved", hasOs);
      }
      if (keysBtn) {
        keysBtn.textContent = hasDg || hasOs ? "🔑 Keys ✓" : "🔑 Keys";
        keysBtn.classList.toggle("ds-synced", hasDg || hasOs);
      }
      if (quickDgKeyInput) quickDgKeyInput.value = settings.deepgramApiKey || "";
      if (quickDgModelInput) quickDgModelInput.value = settings.deepgramModel || "nova-2";
      if (quickDgRegionInput) quickDgRegionInput.value = settings.deepgramRegion || "auto";
      if (quickOsKeyInput) quickOsKeyInput.value = settings.openSubtitlesApiKey || "";
      if (deepgramKeyInput) deepgramKeyInput.value = settings.deepgramApiKey || "";
      if (deepgramModelInput) deepgramModelInput.value = settings.deepgramModel || "nova-2";
      if (openSubsKeyInput) openSubsKeyInput.value = settings.openSubtitlesApiKey || "";
    }

    function openApiKeysPanel(focusField) {
      configPanel.classList.add("ds-hidden");
      if (fetchSubPanel) fetchSubPanel.classList.add("ds-hidden");
      if (!apiKeysPanel) return;
      syncKeyBadges();
      apiKeysPanel.classList.remove("ds-hidden");
      if (typeof desktop.focusWindow === "function") desktop.focusWindow();
      const target = focusField === "os" ? quickOsKeyInput : quickDgKeyInput;
      if (target) setTimeout(() => target.focus(), 30);
    }

    function hydrateControls() {
      modeSelect.value = settings.playerMode || "auto";
      if (asrPresetSelect) asrPresetSelect.value = settings.asrPreset || "parakeet-gpu";
      const pct = Math.min(100, Math.max(1, Number(settings.immersionPercent) || 10));
      immersionSlider.value = String(pct);
      sliderReadout.textContent = `${pct}%`;
      quizSelect.value = String(settings.quizIntervalMinutes ?? 5);

      if (beamWidthInput) beamWidthInput.value = String(settings.asrBeamWidth || 8);
      if (enablePunctInput) enablePunctInput.checked = settings.asrEnablePunctuation !== false;
      if (hotwordsInput) hotwordsInput.value = settings.asrHotwords || "";
      syncKeyBadges();

      vlcHostInput.value = settings.vlcHost || "127.0.0.1";
      vlcPortInput.value = String(settings.vlcPort || 8080);
      vlcPassInput.value = settings.vlcPassword || "deutschstream";
      if (kodiHostInput) kodiHostInput.value = settings.kodiHost || "127.0.0.1";
      if (kodiPortInput) kodiPortInput.value = String(settings.kodiPort || 8081);
      if (kodiUserInput) kodiUserInput.value = settings.kodiUser || "kodi";
      if (kodiPassInput) kodiPassInput.value = settings.kodiPassword || "";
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
        // Keep the last visible subtitle on screen while paused or hovered so the user
        // can freely pause any player and inspect German meanings & pronunciation!
        const isHoveringSub =
          overlay.subtitleBox &&
          typeof overlay.subtitleBox.matches === "function" &&
          overlay.subtitleBox.matches(":hover");
        if (virtualVideo.paused || isHoveringSub || liveAudioActive || historyViewIndex >= 0) {
          return;
        }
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
      const isLiveStreamingCue = Boolean(liveAudioActive && liveAudioCue && cue === liveAudioCue);

      const result = replacer.processCue(cue.text, {
        immersionPercent: settings.immersionPercent,
        vocab: vocabTracker.getVocab(),
        cue,
        recordRecent: shouldRecord,
        pinnedLemmas: isLiveStreamingCue ? liveLockedLemmas : null,
        streamingLock: isLiveStreamingCue,
      });

      // Lock swapped German lemmas for the remainder of this live utterance so they NEVER revert to English
      if (isLiveStreamingCue && result.swapped && result.swapped.length > 0) {
        for (const item of result.swapped) {
          if (item && item.lemma) liveLockedLemmas.add(item.lemma);
        }
      }

      const replaceInHistory = isLiveStreamingCue && !cue.isNewChunk && currentLiveHistoryIdx >= 0;
      recordCaptionHistory(cueKey, cue.text, result.tokens, replaceInHistory);
      if (cue.isNewChunk) {
        cue.isNewChunk = false;
      }

      // While user is actively browsing earlier captions with ◀/▶, don't yank them back to live
      if (historyViewIndex < 0) {
        overlay.renderTokens(result.tokens);
      }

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
      clearCaptionHistory();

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

    async function stopLiveAudio(options) {
      const keepBanner = Boolean(options && options.keepBanner);
      liveAudioActive = false;
      liveAudioStarting = false;
      liveAudioCue = null;
      liveLockedLemmas.clear();
      if (liveChunker) liveChunker.reset();
      clearCaptionHistory();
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
        liveAudioBtn.textContent = "🎙 Live";
        liveAudioBtn.classList.remove("ds-live-active");
      }
      activeAsrProviderLabel = "";
      if (!keepBanner) {
        overlay.hideReplayBanner();
      }
      renderCurrentCue(true);
    }

    async function startLiveAudio() {
      if (!DS.LiveAudioCapturer || !desktop.startAsr || liveAudioStarting) return;
      liveAudioStarting = true;
      const preset = (asrPresetSelect && asrPresetSelect.value) || settings.asrPreset || "parakeet-gpu";
      if (liveAudioBtn) {
        liveAudioBtn.textContent = "Loading...";
        liveAudioBtn.classList.add("ds-live-active");
      }

      const startMsg =
        preset === "deepgram-cloud"
          ? "Connecting to Deepgram cloud stream..."
          : preset.startsWith("parakeet")
          ? "Starting Parakeet TDT 0.6B v2 (first run downloads ~660 MB)..."
          : preset.startsWith("hybrid")
          ? "Starting Two-Pass Hybrid (Zipformer preview + Parakeet finalizer)..."
          : "Starting Zipformer HD streaming model (~69 MB)...";
      overlay.showReplayBanner(startMsg);

      let initRes = null;
      try {
        initRes = await desktop.startAsr({ asrPreset: preset });
      } catch (err) {
        initRes = { ok: false, error: err && err.message ? err.message : String(err) };
      }

      if (!initRes || !initRes.ok) {
        const errMsg =
          (initRes && initRes.error) ||
          "Live Audio ASR unavailable — check terminal logs or run npm install in desktop/";
        await stopLiveAudio({ keepBanner: true });
        overlay.showReplayBanner(errMsg);
        setTimeout(() => {
          if (!liveAudioActive) overlay.hideReplayBanner();
        }, 8500);
        return;
      }

      const provTag = String(initRes.provider || "cpu").toUpperCase();
      activeAsrProviderLabel =
        preset === "deepgram-cloud"
          ? "CLOUD"
          : preset.startsWith("hybrid")
          ? `HYBRID ${provTag}`
          : preset.startsWith("parakeet")
          ? `PKT ${provTag}`
          : "ZIP CPU";

      if (initRes.note) {
        overlay.showReplayBanner(initRes.note);
        setTimeout(() => {
          if (liveAudioActive) overlay.hideReplayBanner();
        }, 6500);
      }

      if (!liveCapturer) {
        liveCapturer = new DS.LiveAudioCapturer({
          continuousStream: preset === "deepgram-cloud",
          onStatus: (msg) => {
            if (!initRes.note) {
              overlay.showReplayBanner(`Live Audio [${activeAsrProviderLabel}]: ${msg}`);
              setTimeout(() => {
                if (liveAudioActive) overlay.hideReplayBanner();
              }, 2400);
            }
          },
          onLevel: (rms) => {
            if (!liveAudioActive) return;
            const activeDot = rms >= 0.0015 ? "●" : "○";
            syncPill.textContent = `${activeDot} ${activeAsrProviderLabel}`;
          },
          onAudioFrame: (pcmFloat32, sampleRate) => {
            if (!liveAudioActive) return;
            desktop.sendAsrFrame(pcmFloat32, sampleRate);
          },
        });
      }

      try {
        if (typeof liveCapturer.setContinuousStream === "function") {
          liveCapturer.setContinuousStream(preset === "deepgram-cloud");
        }
        if (!liveCapturer.active) {
          await liveCapturer.start();
        }
        liveAudioActive = true;
        liveAudioStarting = false;
        currentMediaName = "Live Audio";
        if (liveAudioBtn) {
          liveAudioBtn.textContent = "⏹ Live";
        }
        syncPill.textContent = `● ${activeAsrProviderLabel}`;
        syncPill.className = "ds-sync-pill connected";
        chipSyncLabel.textContent = activeAsrProviderLabel;
      } catch (err) {
        const capErr = `Audio capture failed: ${err && err.message ? err.message : "check OS audio permissions"}`;
        await stopLiveAudio({ keepBanner: true });
        overlay.showReplayBanner(capErr);
        setTimeout(() => {
          if (!liveAudioActive) overlay.hideReplayBanner();
        }, 7000);
      }
    }

    if (typeof desktop.onAsrProgress === "function") {
      desktop.onAsrProgress((info) => {
        if (!info || !info.message) return;
        if (info.status === "ready") {
          if (info.note) {
            overlay.showReplayBanner(info.note);
          } else {
            overlay.hideReplayBanner();
          }
        } else {
          overlay.showReplayBanner(info.message);
        }
      });
    }

    if (typeof desktop.onAsrTranscript === "function") {
      desktop.onAsrTranscript((payload) => {
        if (!liveAudioActive || !payload || !payload.text) return;
        const rawText = String(payload.text).trim();
        if (!rawText) return;

        let displayText = rawText;
        let isNewChunk = true;
        if (liveChunker) {
          const chunk = liveChunker.push(rawText, Boolean(payload.isFinal));
          if (chunk.skip || !chunk.text) return;
          isNewChunk = Boolean(chunk.isNewChunk);
          if (isNewChunk) {
            liveLockedLemmas.clear();
          }
          displayText = chunk.text;
        }

        const nowSec = virtualVideo.currentTime || Date.now() / 1000;
        liveAudioCue = {
          startTime: nowSec,
          endTime: nowSec + 5,
          text: displayText,
          isPartial: !payload.isFinal,
          isNewChunk,
        };
        renderCurrentCue(true);
        // Never auto-clear live subtitles on silence/pause: keep the last view visible
        // until the next spoken words arrive so you can pause and hover words anytime!
        if (liveCueClearTimer) {
          clearTimeout(liveCueClearTimer);
          liveCueClearTimer = null;
        }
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
        if (
          quizModal.isOpen ||
          summaryModal.isOpen ||
          !configPanel.classList.contains("ds-hidden") ||
          (fetchSubPanel && !fetchSubPanel.classList.contains("ds-hidden")) ||
          (apiKeysPanel && !apiKeysPanel.classList.contains("ds-hidden"))
        ) {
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
        syncPill.textContent = `● ${activeAsrProviderLabel || "LIVE"}`;
        syncPill.className = "ds-sync-pill connected";
        chipSyncLabel.textContent = activeAsrProviderLabel || "LIVE";
      } else if (state.player === "vlc" && state.connected) {
        syncPill.textContent = "VLC";
        syncPill.className = "ds-sync-pill connected";
        chipSyncLabel.textContent = "VLC";
      } else if (state.player === "mpv" && state.connected) {
        syncPill.textContent = state.liveCue ? "mpv (live subs)" : "mpv";
        syncPill.className = "ds-sync-pill connected";
        chipSyncLabel.textContent = "mpv";
      } else if (state.player === "kodi" && state.connected) {
        syncPill.textContent = "Kodi";
        syncPill.className = "ds-sync-pill connected";
        chipSyncLabel.textContent = "Kodi";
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

    async function runOnlineSubSearch() {
      if (!fetchSubQuery || !fetchSubResults || !fetchSubStatus) return;
      const q = fetchSubQuery.value.trim();
      fetchSubStatus.textContent = "Searching OpenSubtitles...";
      fetchSubResults.replaceChildren();

      const res = await desktop.searchOnlineSubtitles(q);
      if (!res || !res.ok) {
        fetchSubStatus.textContent = (res && res.error) || "Subtitle search failed.";
        return;
      }
      if (!res.results || res.results.length === 0) {
        fetchSubStatus.textContent = `No English subtitles found for "${res.query || q}".`;
        return;
      }

      fetchSubStatus.textContent = `Found ${res.results.length} English subtitles for "${res.query}" — click one to load:`;
      for (const item of res.results) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ds-fetch-item";
        const left = document.createElement("span");
        left.textContent = item.release || item.fileName;
        const right = document.createElement("span");
        right.className = "ds-fetch-meta";
        right.textContent = `${item.downloads} dl${item.hearingImpaired ? " • HI" : ""}`;
        btn.appendChild(left);
        btn.appendChild(right);
        btn.addEventListener("click", async () => {
          fetchSubStatus.textContent = `Downloading ${item.fileName}...`;
          const dl = await desktop.downloadOnlineSubtitle(item.fileId, item.fileName);
          if (!dl || !dl.ok) {
            fetchSubStatus.textContent = (dl && dl.error) || "Download failed.";
            return;
          }
          loadSubtitlePayload(dl);
          fetchSubPanel.classList.add("ds-hidden");
        });
        fetchSubResults.appendChild(btn);
      }
    }

    if (fetchSubBtn && fetchSubPanel) {
      fetchSubBtn.addEventListener("click", () => {
        configPanel.classList.add("ds-hidden");
        if (apiKeysPanel) apiKeysPanel.classList.add("ds-hidden");
        const opening = fetchSubPanel.classList.contains("ds-hidden");
        fetchSubPanel.classList.toggle("ds-hidden");
        if (opening && fetchSubQuery) {
          if (typeof desktop.focusWindow === "function") desktop.focusWindow();
          if (!fetchSubQuery.value.trim() && currentMediaName && currentMediaName !== "Live Audio") {
            fetchSubQuery.value = currentMediaName;
          }
          setTimeout(() => fetchSubQuery.focus(), 30);
        }
      });
    }
    if (fetchSubKeysBtn) {
      fetchSubKeysBtn.addEventListener("click", () => openApiKeysPanel("os"));
    }
    if (fetchSubSearchBtn) {
      fetchSubSearchBtn.addEventListener("click", runOnlineSubSearch);
    }
    if (fetchSubQuery) {
      fetchSubQuery.addEventListener("keydown", (e) => {
        if (e.key === "Enter") runOnlineSubSearch();
      });
    }
    if (closeFetchSubBtn && fetchSubPanel) {
      closeFetchSubBtn.addEventListener("click", () => {
        fetchSubPanel.classList.add("ds-hidden");
      });
    }

    if (keysBtn && apiKeysPanel) {
      keysBtn.addEventListener("click", () => {
        if (!apiKeysPanel.classList.contains("ds-hidden")) {
          apiKeysPanel.classList.add("ds-hidden");
        } else {
          openApiKeysPanel("dg");
        }
      });
    }
    if (closeKeysBtn && apiKeysPanel) {
      closeKeysBtn.addEventListener("click", () => {
        apiKeysPanel.classList.add("ds-hidden");
      });
    }
    if (toggleDgKeyBtn && quickDgKeyInput) {
      toggleDgKeyBtn.addEventListener("click", () => {
        quickDgKeyInput.type = quickDgKeyInput.type === "password" ? "text" : "password";
      });
    }
    if (toggleOsKeyBtn && quickOsKeyInput) {
      toggleOsKeyBtn.addEventListener("click", () => {
        quickOsKeyInput.type = quickOsKeyInput.type === "password" ? "text" : "password";
      });
    }
    if (pasteDgKeyBtn && quickDgKeyInput) {
      pasteDgKeyBtn.addEventListener("click", async () => {
        const text = typeof desktop.readClipboard === "function" ? await desktop.readClipboard() : "";
        if (text && text.trim()) {
          quickDgKeyInput.value = text.trim();
        }
      });
    }
    if (pasteOsKeyBtn && quickOsKeyInput) {
      pasteOsKeyBtn.addEventListener("click", async () => {
        const text = typeof desktop.readClipboard === "function" ? await desktop.readClipboard() : "";
        if (text && text.trim()) {
          quickOsKeyInput.value = text.trim();
        }
      });
    }
    if (saveKeysBtn && apiKeysPanel) {
      saveKeysBtn.addEventListener("click", async () => {
        settings = await desktop.saveSettings({
          deepgramApiKey: quickDgKeyInput ? quickDgKeyInput.value.trim() : "",
          deepgramModel: (quickDgModelInput && quickDgModelInput.value) || "nova-2",
          deepgramRegion: (quickDgRegionInput && quickDgRegionInput.value) || "auto",
          openSubtitlesApiKey: quickOsKeyInput ? quickOsKeyInput.value.trim() : "",
        });
        syncKeyBadges();
        apiKeysPanel.classList.add("ds-hidden");
        overlay.showReplayBanner("✓ API keys saved locally!");
        setTimeout(() => overlay.hideReplayBanner(), 2500);
        if (liveAudioActive && (settings.asrPreset === "deepgram-cloud")) {
          await startLiveAudio();
        }
      });
    }

    if (asrPresetSelect) {
      asrPresetSelect.addEventListener("change", async () => {
        asrPresetSelect.blur();
        const preset = asrPresetSelect.value;
        settings = await desktop.saveSettings({ asrPreset: preset });
        if (preset === "deepgram-cloud" && !(settings.deepgramApiKey && settings.deepgramApiKey.trim())) {
          openApiKeysPanel("dg");
          return;
        }
        // Hot-swap immediately between GPU / CPU / Hybrid / Cloud if Live Audio is active!
        if (liveAudioActive) {
          await startLiveAudio();
        }
      });
    }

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
      // Allow lowering the slider to immediately reflect on the live caption
      liveLockedLemmas.clear();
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

    if (prevCueBtn) {
      prevCueBtn.addEventListener("click", () => stepHistory(-1));
    }
    if (nextCueBtn) {
      nextCueBtn.addEventListener("click", () => stepHistory(1));
    }
    if (backToLiveBtn) {
      backToLiveBtn.addEventListener("click", () => {
        if (captionHistory.length > 0) {
          showHistoryEntry(captionHistory.length - 1);
        }
      });
    }

    summaryBtn.addEventListener("click", () => openSummary());

    configBtn.addEventListener("click", () => {
      if (fetchSubPanel) fetchSubPanel.classList.add("ds-hidden");
      if (apiKeysPanel) apiKeysPanel.classList.add("ds-hidden");
      const opening = configPanel.classList.contains("ds-hidden");
      configPanel.classList.toggle("ds-hidden");
      if (opening && typeof desktop.focusWindow === "function") {
        desktop.focusWindow();
      }
    });

    closeConfigBtn.addEventListener("click", () => {
      configPanel.classList.add("ds-hidden");
    });

    saveConfigBtn.addEventListener("click", async () => {
      settings = await desktop.saveSettings({
        asrBeamWidth: Number(beamWidthInput && beamWidthInput.value) || 8,
        asrEnablePunctuation: Boolean(!enablePunctInput || enablePunctInput.checked),
        asrHotwords: hotwordsInput ? hotwordsInput.value.trim() : "",
        deepgramApiKey: deepgramKeyInput ? deepgramKeyInput.value.trim() : "",
        deepgramModel: (deepgramModelInput && deepgramModelInput.value) || "nova-3",
        openSubtitlesApiKey: openSubsKeyInput ? openSubsKeyInput.value.trim() : "",
        vlcHost: vlcHostInput.value.trim() || "127.0.0.1",
        vlcPort: Number(vlcPortInput.value) || 8080,
        vlcPassword: vlcPassInput.value,
        kodiHost: (kodiHostInput && kodiHostInput.value.trim()) || "127.0.0.1",
        kodiPort: Number(kodiPortInput && kodiPortInput.value) || 8081,
        kodiUser: (kodiUserInput && kodiUserInput.value.trim()) || "kodi",
        kodiPassword: kodiPassInput ? kodiPassInput.value : "",
        mpvSocketPath: mpvSocketInput.value.trim() || "/tmp/mpvsocket",
      });
      syncKeyBadges();
      configPanel.classList.add("ds-hidden");
      if (liveAudioActive) {
        await startLiveAudio();
      }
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
