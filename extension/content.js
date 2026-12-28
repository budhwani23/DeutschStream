(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  const DEFAULT_SETTINGS = {
    enabled: true,
    immersionPercent: 10,
    quizIntervalMinutes: 5,
  };

  const INTERCEPTOR_SOURCE = "DEUTSCHSTREAM_INTERCEPTOR";

  // 1. Inject page-context interceptor immediately at document_start
  function injectInterceptor() {
    if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.getURL) {
      return;
    }
    const target = document.head || document.documentElement;
    if (!target) {
      document.addEventListener("DOMContentLoaded", injectInterceptor, { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = chrome.runtime.getURL("interceptor.js");
    script.async = false;
    script.onload = function () {
      script.remove();
    };
    script.onerror = function () {
      script.remove();
    };
    target.appendChild(script);
  }

  function detectPlatform() {
    const host = (global.location && global.location.hostname || "").toLowerCase();
    if (host.includes("youtube.com") || host.includes("youtu.be")) return "youtube";
    if (host.includes("netflix.com")) return "netflix";
    return "html5";
  }

  function findPrimaryVideo() {
    const videos = Array.from(document.querySelectorAll("video"));
    if (videos.length === 0) return null;
    if (videos.length === 1) return videos[0];

    // Prefer largest visible or actively playing video
    let best = null;
    let bestScore = -1;
    for (const v of videos) {
      const rect = v.getBoundingClientRect();
      const area = rect.width * rect.height;
      let score = area;
      if (!v.paused && !v.ended) score += 1e7;
      if (v.readyState >= 2) score += 1e5;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  class DeutschStreamController {
    constructor() {
      this.platform = detectPlatform();
      this.settings = { ...DEFAULT_SETTINGS };
      this.dictionary = {};
      this.lemmaMap = {};
      this.dataLoaded = false;

      this.vocabTracker = new DS.VocabTracker();
      this.replacer = new DS.ReplacerEngine({}, {});

      this.youtubeAdapter =
        this.platform === "youtube"
          ? new DS.YouTubeAdapter({
              onCuesLoaded: () => {
                this._syncNativeCaptionVisibility();
                this._renderCurrentCue(true);
              },
              onReset: () => this._handleAdapterReset(),
            })
          : null;

      this.netflixAdapter =
        this.platform === "netflix"
          ? new DS.NetflixAdapter({
              onCuesLoaded: () => {
                this._syncNativeCaptionVisibility();
                this._renderCurrentCue(true);
              },
              onReset: () => this._handleAdapterReset(),
            })
          : null;

      this.activeVideo = null;
      this.html5Adapter = null;
      this.overlay = null;
      this.quizTimer = null;
      this.quizModal = null;
      this.summaryModal = null;

      this.sessionWords = new Map();
      this._summaryShownForVideo = false;
      this._lastCueKey = "";
      this._lastCueText = "";
      this._rollingWordLocks = new Map();
      this._currentHtml5Cue = null;
      this._lastUrl = global.location ? global.location.href : "";
      this._pendingInterceptedPayloads = [];
      this._domObserver = null;
      this._urlCheckInterval = null;
      this._onVideoTimeUpdate = this._handleVideoTimeUpdate.bind(this);
      this._onVideoEnded = this._handleVideoEnded.bind(this);
      this._onWindowMessage = this._handleWindowMessage.bind(this);
      this._onNavigate = this._handleSpaNavigation.bind(this);

      this._initEarlyListeners();
    }

    _initEarlyListeners() {
      // Listen for intercepted subtitles IMMEDIATELY before DOM is ready
      global.addEventListener("message", this._onWindowMessage);
      global.addEventListener("yt-navigate-finish", this._onNavigate);
      global.addEventListener("popstate", this._onNavigate);

      if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener((message) => {
          if (!message) return;
          if (message.type === "DEUTSCHSTREAM_SETTINGS_UPDATED" && message.settings) {
            this._applySettings(message.settings);
          } else if (message.type === "DEUTSCHSTREAM_OPEN_SUMMARY") {
            this.openVideoSummary();
          }
        });
      }

      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, areaName) => {
          if (areaName !== "local") return;
          if (changes.settings && changes.settings.newValue) {
            this._applySettings(changes.settings.newValue);
          }
          if (changes.vocab && changes.vocab.newValue) {
            this.vocabTracker.setVocab(changes.vocab.newValue);
            this._renderCurrentCue(true);
          }
        });
      }
    }

    async start() {
      await Promise.all([this._loadSettingsAndVocab(), this._loadDictionaries()]);
      this.dataLoaded = true;

      // Replay any payloads captured before dictionaries finished loading
      for (const item of this._pendingInterceptedPayloads) {
        this._dispatchInterceptedPayload(item);
      }
      this._pendingInterceptedPayloads = [];

      const bootDom = () => {
        this._scanForVideo();
        this._startDomObserver();
        this._urlCheckInterval = setInterval(() => this._checkUrlChange(), 1000);
      };

      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", bootDom, { once: true });
      } else {
        bootDom();
      }
    }

    async _loadSettingsAndVocab() {
      if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
        return;
      }
      try {
        const data = await chrome.storage.local.get(["settings", "vocab"]);
        this.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
        this.vocabTracker.setVocab(data.vocab || {});
      } catch (err) {
        console.error("[DeutschStream] Storage load error:", err);
      }
    }

    async _loadDictionaries() {
      if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.getURL) {
        return;
      }
      try {
        const ver =
          chrome.runtime.getManifest && chrome.runtime.getManifest().version
            ? `?v=${encodeURIComponent(chrome.runtime.getManifest().version)}`
            : "";
        const [dictResp, lemmaResp] = await Promise.all([
          fetch(chrome.runtime.getURL("data/de_freq_1000.json") + ver, { cache: "no-store" }),
          fetch(chrome.runtime.getURL("data/lemma_map.json") + ver, { cache: "no-store" }),
        ]);
        if (dictResp.ok) {
          this.dictionary = await dictResp.json();
        }
        if (lemmaResp.ok) {
          this.lemmaMap = await lemmaResp.json();
        }
        this.replacer.setData(this.dictionary, this.lemmaMap);
      } catch (err) {
        console.error("[DeutschStream] Failed to load dictionary data:", err);
      }
    }

    _handleWindowMessage(event) {
      if (event.source !== global) return;
      const msg = event.data;
      if (!msg || msg.source !== INTERCEPTOR_SOURCE) return;

      if (!this.dataLoaded) {
        this._pendingInterceptedPayloads.push(msg);
        return;
      }
      this._dispatchInterceptedPayload(msg);
    }

    _dispatchInterceptedPayload(msg) {
      if (msg.platform === "youtube" && this.youtubeAdapter) {
        this.youtubeAdapter.handlePayload(msg.payload, msg.url);
      } else if (msg.platform === "netflix" && this.netflixAdapter) {
        this.netflixAdapter.handlePayload(msg.payload, msg.url);
      }
    }

    _startDomObserver() {
      if (this._domObserver || !document.documentElement) return;
      this._domObserver = new MutationObserver(() => {
        if (!this.activeVideo || !document.contains(this.activeVideo)) {
          this._scanForVideo();
        } else {
          const primary = findPrimaryVideo();
          if (primary && primary !== this.activeVideo) {
            this._bindVideo(primary);
          }
        }
      });
      this._domObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    }

    _checkUrlChange() {
      const current = global.location ? global.location.href : "";
      if (current && current !== this._lastUrl) {
        this._lastUrl = current;
        this._handleSpaNavigation();
      }
    }

    _handleSpaNavigation() {
      this._lastUrl = global.location ? global.location.href : "";
      this._lastCueKey = "";
      this._lastCueText = "";
      this._rollingWordLocks = new Map();
      this._currentHtml5Cue = null;
      this.sessionWords.clear();
      this._summaryShownForVideo = false;
      this.replacer.clearRecent();

      if (this.summaryModal) {
        this.summaryModal.close();
      }

      if (this.youtubeAdapter) {
        this.youtubeAdapter.reset();
      }
      try {
        global.postMessage({ source: "DEUTSCHSTREAM_CONTENT", type: "RESET_VIDEO" }, "*");
      } catch (_) {}
      if (this.netflixAdapter) {
        this.netflixAdapter.reset();
      }
      if (this.quizModal) {
        this.quizModal.cancelReplay();
      }
      if (this.quizTimer) {
        this.quizTimer.reset();
      }
      if (this.overlay) {
        this.overlay.clearCue();
      }

      // Re-scan for new video element after SPA transition settles
      setTimeout(() => this._scanForVideo(), 300);
    }

    _handleAdapterReset() {
      this._lastCueKey = "";
      if (this.overlay) {
        this.overlay.clearCue();
      }
      this._syncNativeCaptionVisibility();
    }

    _scanForVideo() {
      const video = findPrimaryVideo();
      if (video && video !== this.activeVideo) {
        this._bindVideo(video);
      } else if (!video && this.activeVideo) {
        this._teardownVideo();
      }
    }

    _teardownVideo() {
      if (this.activeVideo) {
        this.activeVideo.removeEventListener("timeupdate", this._onVideoTimeUpdate);
        this.activeVideo.removeEventListener("ended", this._onVideoEnded);
      }
      if (this.html5Adapter) {
        this.html5Adapter.destroy();
        this.html5Adapter = null;
      }
      if (this.summaryModal) {
        this.summaryModal.destroy();
        this.summaryModal = null;
      }
      if (this.quizModal) {
        this.quizModal.destroy();
        this.quizModal = null;
      }
      if (this.quizTimer) {
        this.quizTimer.destroy();
        this.quizTimer = null;
      }
      if (this.overlay) {
        this.overlay.destroy();
        this.overlay = null;
      }
      this.activeVideo = null;
      this._lastCueKey = "";
      this._lastCueText = "";
      this._rollingWordLocks = new Map();
      this._currentHtml5Cue = null;
      this.sessionWords.clear();
      this._summaryShownForVideo = false;
    }

    _hasActiveSubtitleCues() {
      if (this.platform === "youtube" && this.youtubeAdapter && this.youtubeAdapter.getAllCues().length > 0) {
        return true;
      }
      if (this.platform === "netflix" && this.netflixAdapter && this.netflixAdapter.getAllCues().length > 0) {
        return true;
      }
      if (this._currentHtml5Cue) {
        return true;
      }
      if (this.html5Adapter && this.html5Adapter.getAllCues().length > 0) {
        return true;
      }
      return false;
    }

    _syncNativeCaptionVisibility() {
      const shouldHide = Boolean(this.settings.enabled) && this._hasActiveSubtitleCues();
      if (this.overlay) {
        this.overlay.setNativeCaptionsHidden(shouldHide);
      }
      if (this.html5Adapter) {
        this.html5Adapter.setSuppressNative(Boolean(this.settings.enabled));
      }
    }

    _bindVideo(video) {
      this._teardownVideo();
      if (!video) return;

      this.activeVideo = video;
      this.overlay = new DS.SubtitleOverlay(video);
      this._syncNativeCaptionVisibility();

      this.html5Adapter = new DS.Html5Adapter(video, {
        suppressNative: Boolean(this.settings.enabled),
        onCueChange: (cue) => {
          this._currentHtml5Cue = cue;
          this._syncNativeCaptionVisibility();
          this._renderCurrentCue(false);
        },
        onCuesLoaded: () => {
          this._syncNativeCaptionVisibility();
          this._renderCurrentCue(true);
        },
      });

      this.quizModal = new DS.QuizModalController({
        video,
        overlay: this.overlay,
        replacer: this.replacer,
        vocabTracker: this.vocabTracker,
        onQuizStart: () => {
          if (this.quizTimer) this.quizTimer.setSuspended(true);
        },
        onQuizEnd: () => {
          if (this.quizTimer) this.quizTimer.setSuspended(false);
        },
        onVocabUpdated: () => {
          this._renderCurrentCue(true);
        },
      });

      this.summaryModal = DS.VideoSummaryModal
        ? new DS.VideoSummaryModal({
            video,
            overlay: this.overlay,
            onOpen: () => {
              if (this.quizTimer) this.quizTimer.setSuspended(true);
            },
            onClose: () => {
              if (this.quizTimer) this.quizTimer.setSuspended(false);
            },
          })
        : null;

      this.quizTimer = new DS.QuizTimer(video, {
        intervalMinutes: this.settings.quizIntervalMinutes,
        getActiveCue: (t) => this._getActiveCue(t),
        getRecentShownWords: () => this.replacer.getRecentShownWords(),
        getVocab: () => this.vocabTracker.getVocab(),
        onTriggerQuiz: (wordItem) => {
          if (this.settings.enabled && this.quizModal && !(this.summaryModal && this.summaryModal.isOpen)) {
            this.quizModal.open(wordItem);
          }
        },
      });
      this.quizTimer.setEnabled(Boolean(this.settings.enabled));

      video.addEventListener("timeupdate", this._onVideoTimeUpdate);
      video.addEventListener("ended", this._onVideoEnded);
      this._renderCurrentCue(true);
    }

    _getActiveCue(currentTime) {
      const t =
        typeof currentTime === "number"
          ? currentTime
          : this.activeVideo
          ? this.activeVideo.currentTime
          : 0;

      if (this.platform === "youtube" && this.youtubeAdapter) {
        const ytCue = this.youtubeAdapter.getActiveCue(t);
        if (ytCue) return ytCue;
      }

      if (this.platform === "netflix" && this.netflixAdapter) {
        const nfCue = this.netflixAdapter.getActiveCue(t);
        if (nfCue) return nfCue;
      }

      if (this._currentHtml5Cue) {
        return this._currentHtml5Cue;
      }

      if (this.html5Adapter) {
        return this.html5Adapter.getActiveCue(t);
      }

      return null;
    }

    _handleVideoTimeUpdate() {
      if (
        this._summaryShownForVideo &&
        this.activeVideo &&
        Number.isFinite(this.activeVideo.duration) &&
        this.activeVideo.currentTime < this.activeVideo.duration - 5
      ) {
        this._summaryShownForVideo = false;
      }
      this._renderCurrentCue(false);
    }

    _handleVideoEnded() {
      if (!this.settings.enabled || this._summaryShownForVideo) return;
      if (this.sessionWords.size === 0) return;
      this._summaryShownForVideo = true;
      this.openVideoSummary();
    }

    openVideoSummary() {
      if (!this.summaryModal) return;
      if (this.quizModal && this.quizModal.isOpen) return;
      if (this.activeVideo && !this.activeVideo.paused) {
        try {
          this.activeVideo.pause();
        } catch (_) {}
      }
      const vocab = this.vocabTracker.getVocab();
      const words = Array.from(this.sessionWords.values()).map((w) => ({
        ...w,
        status: vocab[w.lemma] ? vocab[w.lemma].status : w.status || "new",
      }));
      this.summaryModal.open(words);
    }

    _recordSessionWords(swapped) {
      if (!Array.isArray(swapped) || swapped.length === 0) return;
      for (const item of swapped) {
        if (!item || !item.lemma) continue;
        const existing = this.sessionWords.get(item.lemma);
        if (existing) {
          existing.count += 1;
          existing.status = item.status || existing.status;
        } else {
          const fullGerman = item.fullGerman || item.german || item.displayGerman;
          const phonetic =
            DS.Pronunciation && typeof DS.Pronunciation.toEnglishPronunciation === "function"
              ? DS.Pronunciation.toEnglishPronunciation(fullGerman)
              : "";
          this.sessionWords.set(item.lemma, {
            lemma: item.lemma,
            german: item.german,
            article: item.article,
            fullGerman: fullGerman,
            english: item.english || item.originalEnglish,
            phonetic: phonetic,
            pos: item.pos || "other",
            status: item.status || "new",
            count: 1,
          });
        }
      }
    }

    _renderCurrentCue(force) {
      if (!this.overlay || !this.activeVideo) return;

      if (!this.settings.enabled) {
        this.overlay.clearCue();
        this._lastCueKey = "";
        return;
      }

      const cue = this._getActiveCue(this.activeVideo.currentTime);
      if (!cue || !cue.text) {
        if (this._lastCueKey !== "") {
          this._lastCueKey = "";
          this.overlay.clearCue();
        }
        return;
      }

      const cueKey = `${Math.round((cue.startTime || 0) * 10)}|${cue.text}`;
      const isNewCue = cueKey !== this._lastCueKey;
      if (!isNewCue && !force) {
        return;
      }
      this._lastCueKey = cueKey;

      // Keep word decisions locked across overlapping/rolling caption updates (prevents big <-> groß flicker)
      const prevNorm = (this._lastCueText || "").toLowerCase().trim();
      const nextNorm = cue.text.toLowerCase().trim();
      const sharesPrefixOrRoll =
        prevNorm.length >= 6 &&
        (nextNorm.startsWith(prevNorm.slice(0, Math.min(prevNorm.length, 16))) ||
          nextNorm.includes(prevNorm.slice(-Math.min(prevNorm.length, 18))));
      if (!sharesPrefixOrRoll) {
        this._rollingWordLocks.clear();
      }
      this._lastCueText = cue.text;

      const result = this.replacer.processCue(cue.text, {
        immersionPercent: this.settings.immersionPercent,
        vocab: this.vocabTracker.getVocab(),
        cue: cue,
        recordRecent: isNewCue,
        lockMap: this._rollingWordLocks,
      });

      this.overlay.renderTokens(result.tokens);

      if (isNewCue && result.swapped.length > 0) {
        this._recordSessionWords(result.swapped);
      }

      const trackableSwapped = result.swapped.filter((item) => item.pos !== "func");
      if (isNewCue && trackableSwapped.length > 0) {
        this.vocabTracker.recordWordsSeen(trackableSwapped, {
          sentence: result.hybridText,
          url: global.location ? global.location.href : "",
          timestamp: Number(cue.startTime) || Number(this.activeVideo.currentTime) || 0,
        });
      }
    }

    _applySettings(newSettings) {
      this.settings = { ...DEFAULT_SETTINGS, ...newSettings };
      this._rollingWordLocks.clear();
      this._syncNativeCaptionVisibility();
      if (this.quizTimer) {
        this.quizTimer.setEnabled(Boolean(this.settings.enabled));
        this.quizTimer.setIntervalMinutes(this.settings.quizIntervalMinutes);
      }

      this._renderCurrentCue(true);
    }
  }

  injectInterceptor();

  const controller = new DeutschStreamController();
  DS.controller = controller;
  controller.start();
})(typeof globalThis !== "undefined" ? globalThis : window);
