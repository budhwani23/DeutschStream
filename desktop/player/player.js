(function () {
  "use strict";

  const DS = window.DeutschStream || {};
  const api = window.dsPlayer;

  /**
   * Authentic Multi-Language Target Pronunciation Audio Player (de-DE, es-ES, it-IT, ...).
   * Replaces Electron's default window.speechSynthesis with real native neural TTS cached
   * permanently on disk (~/.deutschstream/tts-cache/) for 0ms offline replay.
   */
  class TargetAudioPlayer {
    constructor() {
      this._memCache = new Map(); // locale|normalizedText -> dataUrl
      this._activeAudio = null;
      this._activeFinish = null;
      this._playToken = 0;
      this._locale = "de-DE";
    }

    setLocale(locale) {
      this._locale = String(locale || "de-DE");
    }

    getLocale() {
      return this._locale;
    }

    stopCurrent() {
      if (this._activeAudio) {
        try {
          this._activeAudio.pause();
          this._activeAudio.src = "";
        } catch (_) {}
        this._activeAudio = null;
      }
      if (this._activeFinish) {
        const done = this._activeFinish;
        this._activeFinish = null;
        try {
          done();
        } catch (_) {}
      }
    }

    async preload(text, localeOverride) {
      const clean = String(text || "").trim();
      const loc = String(localeOverride || this._locale || "de-DE");
      const fn = api && (api.getTtsAudio || api.getGermanAudio);
      if (!clean || typeof fn !== "function") return null;
      const key = `${loc.toLowerCase()}|${clean.toLowerCase()}`;
      if (this._memCache.has(key)) return this._memCache.get(key);
      try {
        const res = await fn(clean, loc);
        if (res && res.ok && res.base64) {
          const dataUrl = `data:${res.mimeType || "audio/mpeg"};base64,${res.base64}`;
          this._memCache.set(key, dataUrl);
          return dataUrl;
        }
      } catch (_) {}
      return null;
    }

    _fallbackStrictLocaleSpeech(text, opts) {
      if (typeof window.speechSynthesis === "undefined") return false;
      const loc = String((opts && opts.locale) || this._locale || "de-DE");
      const langPrefix = loc.split("-")[0].toLowerCase();
      const voices = window.speechSynthesis.getVoices() || [];
      const matchedVoice =
        voices.find((v) => v.lang && v.lang.toLowerCase() === loc.toLowerCase()) ||
        voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(langPrefix));
      // NEVER let a wrong-language OS voice mispronounce target words!
      if (!matchedVoice) return false;

      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = loc;
        u.voice = matchedVoice;
        u.rate = typeof opts.rate === "number" ? opts.rate : 0.9;
        if (typeof opts.onStart === "function") u.onstart = opts.onStart;
        if (typeof opts.onEnd === "function") {
          u.onend = opts.onEnd;
          u.onerror = opts.onEnd;
        }
        window.speechSynthesis.speak(u);
        return true;
      } catch (_) {
        return false;
      }
    }

    speak(text, options) {
      const clean = String(text || "").trim();
      const opts = options || {};
      const loc = String(opts.locale || this._locale || "de-DE");
      if (!clean) {
        if (typeof opts.onEnd === "function") opts.onEnd();
        return false;
      }

      this.stopCurrent();
      const myToken = ++this._playToken;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (this._activeFinish === finish) this._activeFinish = null;
        if (typeof opts.onEnd === "function") opts.onEnd();
      };
      this._activeFinish = finish;

      this.preload(clean, loc)
        .then((dataUrl) => {
          if (myToken !== this._playToken) return;
          if (!dataUrl) {
            const ok = this._fallbackStrictLocaleSpeech(clean, {
              locale: loc,
              rate: opts.rate,
              onStart: opts.onStart,
              onEnd: finish,
            });
            if (!ok) finish();
            return;
          }

          const audio = new Audio(dataUrl);
          audio.preload = "auto";
          if ("preservesPitch" in audio) audio.preservesPitch = true;
          audio.playbackRate = typeof opts.rate === "number" ? opts.rate : 0.96;
          this._activeAudio = audio;

          audio.addEventListener("ended", () => {
            if (this._activeAudio === audio) this._activeAudio = null;
            finish();
          });
          audio.addEventListener("error", () => {
            if (this._activeAudio === audio) this._activeAudio = null;
            finish();
          });

          if (typeof opts.onStart === "function") opts.onStart();
          audio.play().catch(() => {
            if (this._activeAudio === audio) this._activeAudio = null;
            finish();
          });
        })
        .catch(() => {
          if (myToken === this._playToken) finish();
        });

      return true;
    }
  }

  const targetAudio = new TargetAudioPlayer();
  if (DS.Pronunciation) {
    DS.Pronunciation.speakGerman = (text, opts) => targetAudio.speak(text, opts);
    DS.Pronunciation.preloadGerman = (text, loc) => targetAudio.preload(text, loc);
  }

  const EQ_FREQS = [60, 230, 910, 3600, 14000];
  const EQ_PRESETS = {
    flat: [0, 0, 0, 0, 0],
    dialogue: [-3, -1, 4, 6, 2],
    cinema: [6, 4, 0, 2, 3],
    night: [-6, -2, 3, 4, -2],
  };

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => (n < 10 ? `0${n}` : String(n));
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
  }

  /**
   * Web Audio API DSP chain for VLC-style 200% audio boost + 5-band Equalizer.
   */
  class AudioBoostEqChain {
    constructor(videoEl) {
      this.video = videoEl;
      this._ctx = null;
      this._source = null;
      this._filters = [];
      this._gain = null;
      this._volume = 1.0;
      this._bands = [0, 0, 0, 0, 0];
    }

    ensureInit() {
      if (this._ctx) {
        if (this._ctx.state === "suspended") {
          this._ctx.resume().catch(() => {});
        }
        return true;
      }
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        this._ctx = new AudioCtx();
        this._source = this._ctx.createMediaElementSource(this.video);

        let prev = this._source;
        this._filters = EQ_FREQS.map((freq, idx) => {
          const f = this._ctx.createBiquadFilter();
          f.type = idx === 0 ? "lowshelf" : idx === EQ_FREQS.length - 1 ? "highshelf" : "peaking";
          f.frequency.value = freq;
          f.Q.value = 1.1;
          f.gain.value = this._bands[idx] || 0;
          prev.connect(f);
          prev = f;
          return f;
        });

        this._gain = this._ctx.createGain();
        this._gain.gain.value = this._volume;
        prev.connect(this._gain);
        this._gain.connect(this._ctx.destination);
        this.video.volume = 1.0;
        return true;
      } catch (_) {
        return false;
      }
    }

    setVolume(val) {
      const clamped = Math.min(2.0, Math.max(0, Number(val) || 0));
      this._volume = clamped;
      if (clamped > 1.0) {
        this.ensureInit();
      }
      if (this._gain) {
        this._gain.gain.value = clamped;
        this.video.volume = 1.0;
      } else {
        this.video.volume = Math.min(1.0, clamped);
      }
    }

    setBandGain(idx, db) {
      const clamped = Math.min(12, Math.max(-12, Number(db) || 0));
      this._bands[idx] = clamped;
      if (clamped !== 0) this.ensureInit();
      if (this._filters[idx]) {
        this._filters[idx].gain.value = clamped;
      }
    }

    setAllBands(bands) {
      const arr = Array.isArray(bands) ? bands : [0, 0, 0, 0, 0];
      for (let i = 0; i < EQ_FREQS.length; i++) {
        this.setBandGain(i, arr[i] || 0);
      }
    }
  }

  // Adapter matching DeutschStream's SubtitleOverlay interface for QuizModal & VideoSummaryModal
  class PlayerOverlayAdapter {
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
          span.setAttribute("dir", tok.tgtDir || "ltr");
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

          const glossPart = tok.gloss ? document.createElement("span") : null;
          if (glossPart) {
            glossPart.className = "ds-tooltip-gloss";
            glossPart.textContent = `(${tok.gloss})`;
          }

          const activeLoc = targetAudio.getLocale();
          const speakBtn = document.createElement("button");
          speakBtn.type = "button";
          speakBtn.className = "ds-speak-btn";
          speakBtn.innerHTML =
            '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>';
          speakBtn.title = `Listen to ${speakText} (${activeLoc})`;
          speakBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            speakBtn.classList.add("ds-speaking");
            targetAudio.speak(speakText, {
              locale: activeLoc,
              onEnd: () => speakBtn.classList.remove("ds-speaking"),
            });
          });

          // Pre-warm native target-language audio cache on hover so clicking 🔊 plays in 0ms!
          span.addEventListener(
            "mouseenter",
            () => {
              targetAudio.preload(speakText, activeLoc);
            },
            { once: true }
          );

          topRow.appendChild(dePart);
          topRow.appendChild(eqPart);
          topRow.appendChild(enPart);
          if (glossPart) topRow.appendChild(glossPart);
          topRow.appendChild(speakBtn);

          if (tok.status && tok.status !== "new") {
            const meta = document.createElement("span");
            meta.className = "ds-tooltip-meta";
            meta.textContent = tok.status;
            topRow.appendChild(meta);
          }
          tooltip.appendChild(topRow);

          const phonetic =
            DS.LanguageRegistry && typeof DS.LanguageRegistry.toTargetPronunciation === "function"
              ? DS.LanguageRegistry.toTargetPronunciation(speakText, tok.targetLang || "de", DS.Pronunciation)
              : DS.Pronunciation
              ? DS.Pronunciation.toEnglishPronunciation(speakText)
              : "";
          if (phonetic) {
            const phonEl = document.createElement("span");
            phonEl.className = "ds-tooltip-phonetic";
            phonEl.textContent = `Pronounce: "${phonetic}"`;
            tooltip.appendChild(phonEl);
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

  /**
   * Thin facade over <video> supporting native MP4/WebM seeking, MKV virtual offset seeking,
   * live Audio Track switching, and network stream playback.
   */
  class MediaTimelineController {
    constructor(videoEl) {
      this.video = videoEl;
      this.needsRemux = false;
      this.isNetwork = false;
      this.directUrl = "";
      this.remuxBaseUrl = "";
      this.remuxOffsetSec = 0;
      this.audioTrackIndex = 0;
      this.knownDuration = 0;
    }

    loadMedia(media) {
      this.needsRemux = Boolean(media.needsRemux);
      this.isNetwork = Boolean(media.isNetwork);
      this.directUrl = media.directUrl || media.streamUrl || "";
      this.remuxBaseUrl = media.remuxBaseUrl || "";
      this.remuxOffsetSec = 0;
      this.audioTrackIndex = Number(media.audioTrackIndex) || 0;
      this.knownDuration = Number(media.info && media.info.duration) || 0;
      this.video.src = media.streamUrl;
      this.video.load();
    }

    switchAudioTrack(trackIndex) {
      const nextIdx = Math.max(0, Number(trackIndex) || 0);
      if (nextIdx === this.audioTrackIndex || !this.remuxBaseUrl) return;
      const curTime = this.currentTime;
      const wasPaused = this.video.paused;
      const rate = this.video.playbackRate || 1.0;

      this.audioTrackIndex = nextIdx;
      this.needsRemux = true;
      this.remuxOffsetSec = curTime;
      this.video.src = `${this.remuxBaseUrl}?start=${curTime.toFixed(2)}&audio=${nextIdx}`;
      this.video.load();
      this.video.playbackRate = rate;
      if (!wasPaused) {
        this.video.play().catch(() => {});
      }
    }

    get currentTime() {
      const t = Number(this.video.currentTime) || 0;
      return this.needsRemux && !this.isNetwork ? this.remuxOffsetSec + t : t;
    }

    set currentTime(sec) {
      const target = Math.max(0, Math.min(this.duration || 1e9, Number(sec) || 0));
      if (this.needsRemux && !this.isNetwork && this.remuxBaseUrl) {
        const wasPaused = this.video.paused;
        const rate = this.video.playbackRate || 1.0;
        this.remuxOffsetSec = target;
        this.video.src = `${this.remuxBaseUrl}?start=${target.toFixed(2)}&audio=${this.audioTrackIndex}`;
        this.video.load();
        this.video.playbackRate = rate;
        if (!wasPaused) {
          this.video.play().catch(() => {});
        }
      } else {
        this.video.currentTime = target;
      }
      if (!this.isNetwork) {
        api.notifySeek(target);
      }
    }

    get duration() {
      const d = Number(this.video.duration);
      if (Number.isFinite(d) && d > 0) return Math.max(d, this.knownDuration);
      return this.knownDuration || 0;
    }

    get paused() {
      return this.video.paused;
    }

    get playbackRate() {
      return this.video.playbackRate;
    }

    set playbackRate(r) {
      this.video.playbackRate = Number(r) || 1.0;
    }

    play() {
      return this.video.play();
    }

    pause() {
      return this.video.pause();
    }

    addEventListener(type, fn) {
      this.video.addEventListener(type, fn);
    }

    removeEventListener(type, fn) {
      this.video.removeEventListener(type, fn);
    }
  }

  let activePairIdRef = "en->de";
  const desktopStorageAdapter = {
    async get(keys) {
      const out = {};
      if (keys.includes("vocab")) out.vocab = await api.getVocab(activePairIdRef);
      return out;
    },
    async set(obj) {
      if (obj && obj.vocab) await api.saveVocab(obj.vocab, activePairIdRef);
    },
  };

  async function init() {
    const initData = await api.loadInit();
    let settings = initData.settings || {
      enabled: true,
      sourceLang: "en",
      targetLang: "de",
      immersionPercent: 20,
      quizIntervalMinutes: 5,
      asrDevice: "cpu",
      contextAlignerMode: "heuristic",
      ollamaModel: "qwen2.5:3b",
      llmApiKey: "",
      autoNextEpisode: true,
      volume: 1.0,
      eqPreset: "flat",
      eqBands: [0, 0, 0, 0, 0],
      aspectMode: "fit",
    };

    const Registry = DS.LanguageRegistry || {};
    let activePairId = initData.pairId || "en->de";
    let activePairMeta =
      initData.pairMeta ||
      (Registry.getPairMeta ? Registry.getPairMeta(activePairId) : { id: "en->de", source: "en", target: "de", srcDir: "ltr", tgtDir: "ltr", ttsLocale: "de-DE", shortTag: "DE" });
    activePairIdRef = activePairId;
    targetAudio.setLocale(activePairMeta.ttsLocale || "de-DE");

    const videoEl = document.getElementById("videoEl");
    const videoViewport = document.getElementById("videoViewport");
    const audioDsp = new AudioBoostEqChain(videoEl);
    const timeline = new MediaTimelineController(videoEl);
    const overlay = new PlayerOverlayAdapter();
    overlay.subtitleBox.setAttribute("dir", activePairMeta.srcDir || "ltr");
    const srtAdapter = new DS.SrtVttAdapter();
    const replacer = DS.MultiReplacerEngine
      ? new DS.MultiReplacerEngine(initData.languagePack || { entries: initData.dictionary || {}, lemmaMap: initData.lemmaMap || {} }, { pairId: activePairId })
      : new DS.ReplacerEngine(initData.dictionary || {}, initData.lemmaMap || {});
    const vocabTracker = new DS.VocabTracker(desktopStorageAdapter);
    vocabTracker.setVocab(initData.vocab || {});

    // Core Stage & HUD elements
    const stage = document.getElementById("stage");
    const dropZone = document.getElementById("dropZone");
    const dropOpenBtn = document.getElementById("dropOpenBtn");
    const dropUrlBtn = document.getElementById("dropUrlBtn");
    const recentSection = document.getElementById("recentSection");
    const recentList = document.getElementById("recentList");

    const openVideoBtn = document.getElementById("openVideoBtn");
    const openUrlBtn = document.getElementById("openUrlBtn");
    const playlistToggleBtn = document.getElementById("playlistToggleBtn");
    const playlistBtnBadge = document.getElementById("playlistBtnBadge");
    const fileTitleLabel = document.getElementById("fileTitleLabel");
    const statusDot = document.getElementById("statusDot");
    const latencyBadge = document.getElementById("latencyBadge");
    const subStatusLabel = document.getElementById("subStatusLabel");
    const osdToast = document.getElementById("osdToast");

    // Popovers & Triggers
    const tracksPanel = document.getElementById("tracksPanel");
    const tracksToggleBtn = document.getElementById("tracksToggleBtn");
    const audioTrackList = document.getElementById("audioTrackList");
    const subTrackList = document.getElementById("subTrackList");
    const loadSubBtn = document.getElementById("loadSubBtn");
    const exportSrtBtn = document.getElementById("exportSrtBtn");
    const offsetMinusBtn = document.getElementById("offsetMinusBtn");
    const offsetPlusBtn = document.getElementById("offsetPlusBtn");
    const offsetReadout = document.getElementById("offsetReadout");

    const chaptersPanel = document.getElementById("chaptersPanel");
    const chaptersToggleBtn = document.getElementById("chaptersToggleBtn");
    const chapterList = document.getElementById("chapterList");

    const immersionPanel = document.getElementById("immersionPanel");
    const immersionTitle = document.getElementById("immersionTitle");
    const immersionToggleBtn = document.getElementById("immersionToggleBtn");
    const dePillText = document.getElementById("dePillText");
    const immersionSlider = document.getElementById("immersionSlider");
    const sliderReadout = document.getElementById("sliderReadout");
    const sourceLangSelect = document.getElementById("sourceLangSelect");
    const targetLangSelect = document.getElementById("targetLangSelect");
    const swapLangBtn = document.getElementById("swapLangBtn");
    const scriptBridgeSection = document.getElementById("scriptBridgeSection");
    const scriptBtns = Array.from(document.querySelectorAll("[data-script]"));
    const asrEngineLabel = document.getElementById("asrEngineLabel");
    const alignerBtns = Array.from(document.querySelectorAll("[data-aligner]"));
    const ollamaConfigBox = document.getElementById("ollamaConfigBox");
    const ollamaModelInput = document.getElementById("ollamaModelInput");
    const runAlignBtn = document.getElementById("runAlignBtn");
    const openaiConfigBox = document.getElementById("openaiConfigBox");
    const llmApiKeyInput = document.getElementById("llmApiKeyInput");
    const runAlignCloudBtn = document.getElementById("runAlignCloudBtn");
    const quizBtns = Array.from(document.querySelectorAll("[data-quiz]"));
    const deviceBtns = Array.from(document.querySelectorAll("[data-device]"));
    const summaryBtn = document.getElementById("summaryBtn");
    const syncBtn = document.getElementById("syncBtn");

    let alignedCuesByKey = {};

    const eqPanel = document.getElementById("eqPanel");
    const eqToggleBtn = document.getElementById("eqToggleBtn");
    const speedBtns = Array.from(document.querySelectorAll("[data-speed]"));
    const aspectBtns = Array.from(document.querySelectorAll("[data-aspect]"));
    const eqPresetBtns = Array.from(document.querySelectorAll("[data-preset]"));
    const eqSliders = Array.from(document.querySelectorAll(".dsp-eq-slider"));
    const resetEqBtn = document.getElementById("resetEqBtn");
    const snapshotBtn = document.getElementById("snapshotBtn");

    const urlPanel = document.getElementById("urlPanel");
    const networkUrlInput = document.getElementById("networkUrlInput");
    const playUrlBtn = document.getElementById("playUrlBtn");
    const closeUrlBtn = document.getElementById("closeUrlBtn");

    const playlistDrawer = document.getElementById("playlistDrawer");
    const playlistCount = document.getElementById("playlistCount");
    const playlistItemsEl = document.getElementById("playlistItems");
    const autoNextCheck = document.getElementById("autoNextCheck");
    const closePlaylistBtn = document.getElementById("closePlaylistBtn");

    const resumeBanner = document.getElementById("resumeBanner");
    const resumeText = document.getElementById("resumeText");
    const startOverBtn = document.getElementById("startOverBtn");
    const dismissResumeBtn = document.getElementById("dismissResumeBtn");

    // Bottom OSC Transport
    const scrubberWrap = document.getElementById("scrubberWrap");
    const scrubTooltip = document.getElementById("scrubTooltip");
    const scrubProgress = document.getElementById("scrubProgress");
    const scrubThumb = document.getElementById("scrubThumb");
    const seekBar = document.getElementById("seekBar");
    const lookaheadBar = document.getElementById("lookaheadBar");
    const chapterMarkers = document.getElementById("chapterMarkers");
    const currentTimeLabel = document.getElementById("currentTimeLabel");
    const durationLabel = document.getElementById("durationLabel");
    const prevEpBtn = document.getElementById("prevEpBtn");
    const playPauseBtn = document.getElementById("playPauseBtn");
    const playIconSvg = document.getElementById("playIconSvg");
    const pauseIconSvg = document.getElementById("pauseIconSvg");
    const nextEpBtn = document.getElementById("nextEpBtn");
    const back5Btn = document.getElementById("back5Btn");
    const fwd5Btn = document.getElementById("fwd5Btn");
    const muteBtn = document.getElementById("muteBtn");
    const volumeSlider = document.getElementById("volumeSlider");
    const volumeReadout = document.getElementById("volumeReadout");
    const fullscreenBtn = document.getElementById("fullscreenBtn");

    const prevCueBtn = document.getElementById("prevCueBtn");
    const nextCueBtn = document.getElementById("nextCueBtn");
    const historyBar = document.getElementById("historyBar");
    const historyLabel = document.getElementById("historyLabel");
    const jumpCueBtn = document.getElementById("jumpCueBtn");
    const backLiveBtn = document.getElementById("backLiveBtn");

    let currentMedia = null;
    let subtitleOffset = 0;
    let lastCueKey = "";
    let summaryShownForVideo = false;
    let userScrubbing = false;
    let lastResumeSavedAt = 0;
    let historyBrowseIdx = -1;
    let playlist = [];
    let playlistIdx = -1;
    let activeSubKey = "ai";
    let preMuteVol = 1.0;
    let hudHideTimer = null;
    let osdTimer = null;
    const sessionWords = new Map();

    // ================================================================
    // Popover & Auto-Hiding HUD Management
    // ================================================================
    const popovers = [
      { panel: tracksPanel, trigger: tracksToggleBtn },
      { panel: chaptersPanel, trigger: chaptersToggleBtn },
      { panel: immersionPanel, trigger: immersionToggleBtn },
      { panel: eqPanel, trigger: eqToggleBtn },
      { panel: urlPanel, trigger: openUrlBtn },
    ];

    function anyPopoverOpen() {
      return (
        popovers.some((p) => !p.panel.classList.contains("ds-hidden")) ||
        !playlistDrawer.classList.contains("ds-hidden")
      );
    }

    function closeAllPopovers(exceptPanel) {
      for (const p of popovers) {
        if (p.panel !== exceptPanel) {
          p.panel.classList.add("ds-hidden");
          if (p.trigger) p.trigger.classList.remove("dsp-active");
        }
      }
    }

    function togglePopover(panel, trigger, onOpen) {
      const opening = panel.classList.contains("ds-hidden");
      closeAllPopovers(opening ? panel : null);
      if (opening) {
        playlistDrawer.classList.add("ds-hidden");
        playlistToggleBtn.classList.remove("dsp-active");
        document.body.classList.remove("dsp-playlist-open");
      }
      panel.classList.toggle("ds-hidden", !opening);
      if (trigger) trigger.classList.toggle("dsp-active", opening);
      if (opening) {
        showHudNow();
        if (typeof onOpen === "function") onOpen();
      } else {
        scheduleHudHide();
      }
    }

    function showHudNow() {
      document.body.classList.remove("dsp-hud-hidden");
      scheduleHudHide();
    }

    function scheduleHudHide() {
      if (hudHideTimer) clearTimeout(hudHideTimer);
      if (!currentMedia || timeline.paused || anyPopoverOpen() || quizModal.isOpen || summaryModal.isOpen) {
        document.body.classList.remove("dsp-hud-hidden");
        return;
      }
      hudHideTimer = setTimeout(() => {
        if (!timeline.paused && !anyPopoverOpen() && !quizModal.isOpen && !summaryModal.isOpen) {
          document.body.classList.add("dsp-hud-hidden");
        }
      }, 2800);
    }

    function showOsd(text, ms = 1400) {
      osdToast.textContent = text;
      osdToast.classList.remove("ds-hidden");
      if (osdTimer) clearTimeout(osdTimer);
      osdTimer = setTimeout(() => osdToast.classList.add("ds-hidden"), ms);
    }

    function setBadge(text, state) {
      latencyBadge.textContent = text;
      statusDot.className = `dsp-status-dot dsp-dot-${state || "idle"}`;
    }

    // ================================================================
    // Recent Files (Continue Watching on Quiet Empty State)
    // ================================================================
    function renderRecentFiles(recents) {
      if (!Array.isArray(recents) || recents.length === 0) {
        recentSection.classList.add("ds-hidden");
        return;
      }
      recentList.replaceChildren();
      recents.forEach((item) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dsp-recent-item";
        const name = document.createElement("span");
        name.className = "dsp-recent-name";
        name.textContent = item.fileName;
        const meta = document.createElement("span");
        meta.className = "dsp-recent-meta";
        meta.textContent =
          item.duration > 0
            ? `${formatTime(item.position)} / ${formatTime(item.duration)}`
            : formatTime(item.position);
        btn.appendChild(name);
        btn.appendChild(meta);
        btn.addEventListener("click", async () => {
          const media = await api.openVideoPath(item.filePath);
          await handleOpenedMedia(media);
        });
        recentList.appendChild(btn);
      });
      recentSection.classList.remove("ds-hidden");
    }
    renderRecentFiles(initData.recentFiles || []);

    // ================================================================
    // Controls Hydration (Speed, Aspect, EQ, Volume, Immersion)
    // ================================================================
    function updateSegmented(btns, attr, activeVal) {
      btns.forEach((b) => b.classList.toggle("active", String(b.dataset[attr]) === String(activeVal)));
    }

    function applyAspectMode(mode) {
      const m = mode || "fit";
      videoViewport.className = `dsp-video-viewport dsp-aspect-${m.replace(":", "-")}`;
      updateSegmented(aspectBtns, "aspect", m);
    }

    function updateVolumeUi(val) {
      const pct = Math.round((Number(val) || 0) * 100);
      volumeReadout.textContent = `${pct}%`;
      volumeReadout.classList.toggle("boosted", pct > 100);
      volumeSlider.value = String(val);
    }

    function updateEqSlidersUi(bands) {
      eqSliders.forEach((sl, idx) => {
        const db = Number(bands[idx]) || 0;
        sl.value = String(db);
        const valEl = document.querySelector(`[data-band-val="${idx}"]`);
        if (valEl) valEl.textContent = `${db > 0 ? "+" : ""}${db}`;
      });
    }

    function updateImmersionUi(pct) {
      const tag = (activePairMeta && activePairMeta.shortTag) || "DE";
      const tgtName = (activePairMeta && activePairMeta.targetMeta && activePairMeta.targetMeta.name) || "German";
      immersionSlider.value = String(pct);
      sliderReadout.textContent = `${pct}%`;
      dePillText.textContent = `${tag} ${pct}%`;
      if (immersionTitle) immersionTitle.textContent = `${tgtName} Immersion`;
    }

    function updateAlignerUi(mode) {
      const m = mode || "heuristic";
      updateSegmented(alignerBtns, "aligner", m);
      ollamaConfigBox.classList.toggle("ds-hidden", m !== "ollama");
      openaiConfigBox.classList.toggle("ds-hidden", m !== "openai");
    }

    function updateOffsetUi() {
      const v = Math.round(subtitleOffset * 100) / 100;
      offsetReadout.textContent = `${v > 0 ? "+" : ""}${v.toFixed(v % 1 === 0 ? 1 : 2)}s`;
    }

    function updateScriptAndAsrUi() {
      const src = (activePairMeta && activePairMeta.source) || "en";
      const isHindustani = src === "ur" || src === "hi";
      scriptBridgeSection.classList.toggle("ds-hidden", !isHindustani);
      const curScript = settings.hindustaniScript || "native";
      updateSegmented(scriptBtns, "script", curScript);

      // Update subtitle direction dynamically based on chosen Hindustani display script or source language!
      let dir = (activePairMeta && activePairMeta.srcDir) || "ltr";
      if (isHindustani) {
        if (curScript === "urdu") dir = "rtl";
        else if (curScript === "hindi" || curScript === "roman") dir = "ltr";
      }
      overlay.subtitleBox.setAttribute("dir", dir);

      if (asrEngineLabel) {
        asrEngineLabel.textContent =
          src === "en"
            ? "Look-Ahead AI Engine (Parakeet EN)"
            : `Look-Ahead AI Engine (Whisper Turbo ${src.toUpperCase()})`;
      }
    }

    function updateLangPickerUi() {
      if (sourceLangSelect) sourceLangSelect.value = (activePairMeta && activePairMeta.source) || "en";
      if (targetLangSelect) targetLangSelect.value = (activePairMeta && activePairMeta.target) || "de";
    }

    function hydrateControls() {
      const pct = Math.min(100, Math.max(1, Number(settings.immersionPercent) || 20));
      updateImmersionUi(pct);
      updateLangPickerUi();
      updateScriptAndAsrUi();
      updateAlignerUi(settings.contextAlignerMode || "heuristic");
      ollamaModelInput.value = settings.ollamaModel || "qwen2.5:3b";
      llmApiKeyInput.value = settings.llmApiKey || "";
      updateSegmented(quizBtns, "quiz", settings.quizIntervalMinutes ?? 5);
      updateSegmented(deviceBtns, "device", settings.asrDevice || "cpu");
      updateSegmented(speedBtns, "speed", "1");
      autoNextCheck.checked = settings.autoNextEpisode !== false;

      const vol = Math.min(2.0, Math.max(0, Number(settings.volume ?? 1.0)));
      updateVolumeUi(vol);
      audioDsp.setVolume(vol);

      const preset = settings.eqPreset || "flat";
      updateSegmented(eqPresetBtns, "preset", preset);
      const bands = Array.isArray(settings.eqBands) ? settings.eqBands : [0, 0, 0, 0, 0];
      updateEqSlidersUi(bands);
      if (bands.some((b) => b !== 0)) audioDsp.setAllBands(bands);

      applyAspectMode(settings.aspectMode || "fit");
      updateOffsetUi();
    }

    // ================================================================
    // Quiz & Summary Modals
    // ================================================================
    const summaryModal = new DS.VideoSummaryModal({
      video: timeline,
      overlay,
      onOpen: () => {
        quizTimer.setSuspended(true);
        showHudNow();
      },
      onClose: () => {
        quizTimer.setSuspended(false);
        scheduleHudHide();
      },
    });

    const quizModal = new DS.QuizModalController({
      video: timeline,
      overlay,
      replacer,
      vocabTracker,
      onQuizStart: () => {
        quizTimer.setSuspended(true);
        showHudNow();
      },
      onQuizEnd: () => {
        quizTimer.setSuspended(false);
        scheduleHudHide();
      },
      onVocabUpdated: () => renderCurrentCue(true),
    });

    function getActiveCue(t) {
      const adjusted = Math.max(0, (Number(t) || 0) + subtitleOffset);
      return srtAdapter.getActiveCue(adjusted);
    }

    const quizTimer = new DS.QuizTimer(timeline, {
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

    hydrateControls();

    function openSummary() {
      if (quizModal.isOpen) return;
      closeAllPopovers();
      timeline.pause();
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
            phonetic: DS.Pronunciation ? DS.Pronunciation.toEnglishPronunciation(fullGerman) : "",
            pos: item.pos || "other",
            status: item.status || "new",
            count: 1,
          });
        }
      }
    }

    function findCueIndexAtTime(t) {
      const cues = srtAdapter.cues || [];
      const adjusted = Math.max(0, (Number(t) || 0) + subtitleOffset);
      let latestIdx = -1;
      for (let i = 0; i < cues.length; i++) {
        if (cues[i].startTime <= adjusted) latestIdx = i;
        else break;
      }
      return latestIdx;
    }

    function updateHistoryUi() {
      const total = (srtAdapter.cues || []).length;
      const inHistory = historyBrowseIdx >= 0 && historyBrowseIdx < total;
      const refIdx = inHistory ? historyBrowseIdx : findCueIndexAtTime(timeline.currentTime);
      prevCueBtn.disabled = total === 0 || refIdx <= 0;
      nextCueBtn.disabled = !inHistory;

      if (inHistory) {
        const c = srtAdapter.cues[historyBrowseIdx];
        historyLabel.textContent = `Line ${historyBrowseIdx + 1} / ${total} (${formatTime(c.startTime)})`;
        historyBar.classList.remove("ds-hidden");
      } else {
        historyBar.classList.add("ds-hidden");
      }
    }

    function renderCueObject(cue, record) {
      if (!cue || !cue.text) return;
      const cueKey = `${Math.round((Number(cue.startTime) || 0) * 10)}|${String(cue.text).trim()}`;
      let displaySourceText = cue.text;
      const src = (activePairMeta && activePairMeta.source) || "en";
      if (
        (src === "ur" || src === "hi") &&
        DS.ScriptBridge &&
        typeof DS.ScriptBridge.convertHindustaniScript === "function"
      ) {
        const prefScript = settings.hindustaniScript || "native";
        const effectiveScript = prefScript === "native" ? (src === "ur" ? "urdu" : "hindi") : prefScript;
        displaySourceText = DS.ScriptBridge.convertHindustaniScript(cue.text, effectiveScript);
      }

      const result = replacer.processCue(displaySourceText, {
        immersionPercent: settings.immersionPercent,
        vocab: vocabTracker.getVocab(),
        cue,
        recordRecent: Boolean(record),
        alignedMap: alignedCuesByKey[cueKey] || null,
      });
      overlay.renderTokens(result.tokens);

      if (record && result.swapped.length > 0) {
        recordSessionWords(result.swapped);
        const trackable = result.swapped.filter((i) => i.pos !== "func");
        if (trackable.length > 0) {
          vocabTracker.recordWordsSeen(trackable, {
            sentence: result.hybridText,
            url: currentMedia ? `local://${currentMedia.fileName}` : "",
            timestamp: Number(cue.startTime) || 0,
          });
        }
      }
    }

    function renderCurrentCue(force) {
      if (!settings.enabled || activeSubKey === "off") {
        overlay.clearCue();
        lastCueKey = "";
        return;
      }

      if (historyBrowseIdx >= 0 && srtAdapter.cues[historyBrowseIdx]) {
        if (force) renderCueObject(srtAdapter.cues[historyBrowseIdx], false);
        updateHistoryUi();
        return;
      }

      const cue = getActiveCue(timeline.currentTime);
      if (!cue || !cue.text) {
        const hovering =
          overlay.subtitleBox &&
          typeof overlay.subtitleBox.matches === "function" &&
          overlay.subtitleBox.matches(":hover");
        if (timeline.paused || hovering) {
          updateHistoryUi();
          return;
        }
        if (lastCueKey !== "") {
          lastCueKey = "";
          overlay.clearCue();
        }
        updateHistoryUi();
        return;
      }

      const cueKey = `${Math.round((cue.startTime || 0) * 10)}|${cue.text}`;
      const isNewCue = cueKey !== lastCueKey;
      if (!isNewCue && !force) return;
      lastCueKey = cueKey;

      renderCueObject(cue, isNewCue);
      updateHistoryUi();
    }

    // ================================================================
    // Playlist, Multi-Track Audio/Sub Popovers & Chapter List
    // ================================================================
    function renderPlaylistUi() {
      playlistCount.textContent = String(playlist.length);
      if (playlist.length > 1) {
        playlistBtnBadge.textContent = String(playlist.length);
        playlistBtnBadge.classList.remove("ds-hidden");
      } else {
        playlistBtnBadge.classList.add("ds-hidden");
      }
      prevEpBtn.disabled = playlistIdx <= 0;
      nextEpBtn.disabled = playlistIdx < 0 || playlistIdx >= playlist.length - 1;
      playlistItemsEl.replaceChildren();

      playlist.forEach((item, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `dsp-pl-item${idx === playlistIdx ? " active" : ""}`;
        const num = document.createElement("span");
        num.className = "dsp-pl-num";
        num.textContent = String(idx + 1).padStart(2, "0");
        const name = document.createElement("span");
        name.className = "dsp-pl-name";
        name.textContent = item.fileName;
        name.title = item.fileName;
        btn.appendChild(num);
        btn.appendChild(name);
        btn.addEventListener("click", async () => {
          playlistIdx = idx;
          const media = await api.openVideoPath(item.filePath);
          await handleOpenedMedia(media, { preservePlaylist: true });
        });
        playlistItemsEl.appendChild(btn);
      });
    }

    function createMenuRow(label, metaText, isActive, onClick) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `dsp-menu-item${isActive ? " active" : ""}`;
      const lbl = document.createElement("span");
      lbl.className = "dsp-menu-label";
      lbl.textContent = label;
      lbl.title = label;
      btn.appendChild(lbl);

      if (metaText) {
        const meta = document.createElement("span");
        meta.className = "dsp-menu-meta";
        meta.textContent = metaText;
        btn.appendChild(meta);
      } else if (isActive) {
        const chk = document.createElement("span");
        chk.className = "dsp-menu-check";
        chk.textContent = "✓";
        btn.appendChild(chk);
      }
      btn.addEventListener("click", onClick);
      return btn;
    }

    function renderTracksMenu() {
      const info = (currentMedia && currentMedia.info) || {};
      const audioTracks = Array.isArray(info.audioTracks) ? info.audioTracks : [];
      const subTracks = Array.isArray(info.subtitleTracks) ? info.subtitleTracks : [];

      // Audio Column
      audioTrackList.replaceChildren();
      if (audioTracks.length === 0) {
        audioTrackList.appendChild(createMenuRow("Default Audio", "", true, () => {}));
      } else {
        audioTracks.forEach((t) => {
          const lang = t.language && t.language !== "und" ? t.language.toUpperCase() : `Track ${t.index + 1}`;
          const label = t.title || lang;
          const meta = t.channels || t.codec.toUpperCase();
          const active = t.index === timeline.audioTrackIndex;
          audioTrackList.appendChild(
            createMenuRow(label, active ? "✓" : meta, active, () => {
              timeline.switchAudioTrack(t.index);
              renderTracksMenu();
              showOsd(`Audio: ${label}`);
            })
          );
        });
      }

      // Subtitles Column
      subTrackList.replaceChildren();
      if (currentMedia && !currentMedia.isNetwork) {
        subTracks.forEach((s) => {
          const key = `sub:${s.index}`;
          const lang = s.language && s.language !== "und" ? s.language.toUpperCase() : `Track ${s.index + 1}`;
          const label = s.isBitmap ? `${s.title || lang} (PGS → AI)` : s.title || lang;
          const active = activeSubKey === key;
          subTrackList.appendChild(
            createMenuRow(label, active ? "✓" : s.codec.toUpperCase(), active, async () => {
              if (s.isBitmap) {
                activeSubKey = "ai";
                renderTracksMenu();
                showOsd("Blu-ray PGS detected — running AI Look-Ahead");
                await engageLookahead(currentMedia, timeline.currentTime);
                return;
              }
              const res = await api.extractSubtitleTrack(currentMedia.filePath, s.index);
              if (res && res.ok && res.content) {
                activeSubKey = key;
                loadSubtitleText(res);
                renderTracksMenu();
                showOsd(`Subtitles: ${label}`);
              } else {
                activeSubKey = "ai";
                renderTracksMenu();
                await engageLookahead(currentMedia, timeline.currentTime);
              }
            })
          );
        });

        subTrackList.appendChild(
          createMenuRow("AI Look-Ahead", activeSubKey === "ai" ? "✓" : "0ms AI", activeSubKey === "ai", async () => {
            activeSubKey = "ai";
            renderTracksMenu();
            closeAllPopovers();
            await engageLookahead(currentMedia, timeline.currentTime);
          })
        );
      }

      subTrackList.appendChild(
        createMenuRow("Off", activeSubKey === "off" ? "✓" : "", activeSubKey === "off", () => {
          activeSubKey = "off";
          overlay.clearCue();
          setBadge("Subtitles Off", "idle");
          renderTracksMenu();
          showOsd("Subtitles Off");
        })
      );
    }

    function renderChaptersUi(chapters, duration) {
      chapterMarkers.replaceChildren();
      chapterList.replaceChildren();
      if (!Array.isArray(chapters) || chapters.length === 0) {
        chaptersToggleBtn.classList.add("ds-hidden");
        return;
      }

      chaptersToggleBtn.classList.remove("ds-hidden");
      const curT = timeline.currentTime;
      let activeIdx = 0;
      chapters.forEach((ch, idx) => {
        if (ch.startTime <= curT + 0.5) activeIdx = idx;
      });

      chapters.forEach((ch, idx) => {
        if (duration > 0 && ch.startTime > 0 && ch.startTime < duration) {
          const tick = document.createElement("span");
          tick.className = "dsp-chapter-tick";
          tick.style.left = `${(ch.startTime / duration) * 100}%`;
          chapterMarkers.appendChild(tick);
        }

        const label = ch.title || `Chapter ${idx + 1}`;
        chapterList.appendChild(
          createMenuRow(label, formatTime(ch.startTime), idx === activeIdx, () => {
            timeline.currentTime = ch.startTime;
            renderCurrentCue(true);
            closeAllPopovers();
            showOsd(label);
          })
        );
      });
    }

    async function triggerContextAlignmentIfEnabled() {
      const mode = settings.contextAlignerMode || "heuristic";
      const cues = srtAdapter.cues || [];
      if (mode === "heuristic" || cues.length === 0 || !api.alignCues) return;
      const mediaId = (currentMedia && (currentMedia.filePath || currentMedia.fileName)) || "session";
      const res = await api.alignCues(mediaId, activePairId, cues.slice(0, 20));
      if (res && res.ok && res.byCueKey) {
        alignedCuesByKey = { ...alignedCuesByKey, ...res.byCueKey };
        renderCurrentCue(true);
        if (res.newlyAligned > 0) {
          showOsd(`Context-aligned ${res.newlyAligned} cues (${mode})`);
        }
      } else if (res && res.error) {
        showOsd(res.error, 2800);
      }
    }

    async function switchLanguagePair(src, tgt) {
      const res = await api.loadLanguagePack(src, tgt);
      if (!res || !res.ok) return null;
      activePairId = res.pairId;
      activePairMeta = res.pairMeta;
      activePairIdRef = activePairId;
      const keepPct = Number(settings.immersionPercent) || 20;
      settings = { ...(res.settings || settings), immersionPercent: keepPct };
      alignedCuesByKey = {};
      sessionWords.clear();
      targetAudio.setLocale(activePairMeta.ttsLocale || "de-DE");
      overlay.subtitleBox.setAttribute("dir", activePairMeta.srcDir || "ltr");
      if (typeof replacer.setLanguagePack === "function") {
        replacer.setLanguagePack(res.languagePack, { pairId: activePairId });
      }
      vocabTracker.setVocab(res.vocab || {});
      updateLangPickerUi();
      updateScriptAndAsrUi();
      updateImmersionUi(settings.immersionPercent || 20);
      lastCueKey = "";
      renderCurrentCue(true);
      showOsd(`Language: ${activePairMeta.label}`);
      triggerContextAlignmentIfEnabled();
      return res;
    }

    function applyCuesArray(cues, sourceLabel) {
      srtAdapter.cues = (cues || []).slice().sort((a, b) => a.startTime - b.startTime);
      exportSrtBtn.disabled = srtAdapter.cues.length === 0;
      if (sourceLabel) subStatusLabel.textContent = sourceLabel;
      renderCurrentCue(true);
      triggerContextAlignmentIfEnabled();
    }

    function loadSubtitleText(subPayload) {
      if (!subPayload || !subPayload.content) return;
      const cues = srtAdapter.loadText(subPayload.content);
      exportSrtBtn.disabled = cues.length === 0;
      historyBrowseIdx = -1;
      lastCueKey = "";
      alignedCuesByKey = {};
      lookaheadBar.style.width = "100%";

      const labelMap = {
        sibling: `Sibling SRT · ${cues.length} lines`,
        "embedded-ffmpeg": `Embedded Track · ${cues.length} lines`,
        "cached-asr": `Cached AI · ${cues.length} lines`,
        direct: `${subPayload.fileName} · ${cues.length} lines`,
      };
      setBadge("0ms", "ready");
      subStatusLabel.textContent = labelMap[subPayload.source] || `${cues.length} lines`;
      renderCurrentCue(true);
      triggerContextAlignmentIfEnabled();
    }

    async function engageLookahead(media, startAtSec) {
      if (!media || media.isNetwork) return;
      setBadge("AI Look-Ahead…", "working");
      const srcLang = (activePairMeta && activePairMeta.source) || "en";
      const engineName = srcLang === "en" ? "Parakeet" : `Whisper Turbo (${srcLang.toUpperCase()})`;
      const bitmapNote = media.bitmapOnlySubtitles
        ? `Blu-ray PGS detected — pre-transcribing with ${engineName}…`
        : `Pre-transcribing first 25s ahead (${engineName})…`;
      subStatusLabel.textContent = bitmapNote;
      overlay.showReplayBanner(bitmapNote);

      const dur = media.info && media.info.duration ? media.info.duration : 60;
      const res = await api.startLookahead(
        media.filePath,
        dur,
        startAtSec || 0,
        timeline.audioTrackIndex,
        srcLang
      );
      overlay.hideReplayBanner();

      if (!res || !res.ok) {
        setBadge("No Subtitles", "idle");
        subStatusLabel.textContent = (res && res.error) || "Look-ahead ASR unavailable";
        return;
      }

      activeSubKey = "ai";
      applyCuesArray(
        res.cues,
        `Look-Ahead · ${res.completedChunks}/${res.totalChunks} chunks (${String(res.provider || "cpu").toUpperCase()})`
      );
      const pct = Math.round((res.completedChunks / Math.max(1, res.totalChunks)) * 100);
      lookaheadBar.style.width = `${pct}%`;
      setBadge(pct >= 100 ? "0ms" : `0ms (${pct}%)`, "ready");
      renderTracksMenu();
    }

    async function handleOpenedMedia(media, opts) {
      if (!media || !media.ok) {
        if (media && media.error) {
          showOsd(media.error, 3500);
        }
        return;
      }

      const preservePlaylist = Boolean(opts && opts.preservePlaylist);
      currentMedia = media;
      sessionWords.clear();
      replacer.clearRecent();
      srtAdapter.cues = [];
      lastCueKey = "";
      historyBrowseIdx = -1;
      subtitleOffset = 0;
      updateOffsetUi();
      summaryShownForVideo = false;
      exportSrtBtn.disabled = true;
      lookaheadBar.style.width = "0%";
      scrubProgress.style.width = "0%";
      scrubThumb.style.left = "0%";
      resumeBanner.classList.add("ds-hidden");
      closeAllPopovers();
      overlay.clearCue();

      if (!preservePlaylist) {
        if (opts && Array.isArray(opts.customPlaylist) && opts.customPlaylist.length > 0) {
          playlist = opts.customPlaylist;
        } else if (Array.isArray(media.siblings) && media.siblings.length > 0) {
          playlist = media.siblings;
        } else {
          playlist = [{ filePath: media.filePath, fileName: media.fileName }];
        }
        playlistIdx = Math.max(
          0,
          playlist.findIndex((p) => p.filePath === media.filePath)
        );
      }

      const info = media.info || {};
      const subTracks = Array.isArray(info.subtitleTracks) ? info.subtitleTracks : [];
      if (media.subtitle && media.subtitle.source === "embedded-ffmpeg") {
        const firstText = subTracks.find((s) => !s.isBitmap);
        activeSubKey = firstText ? `sub:${firstText.index}` : "ai";
      } else {
        activeSubKey = "ai";
      }

      document.body.classList.remove("dsp-empty");
      dropZone.classList.add("ds-hidden");
      fileTitleLabel.textContent = media.fileName;
      document.title = `${media.fileName} — LinguaStream`;

      renderPlaylistUi();
      renderTracksMenu();
      renderChaptersUi(info.chapters || [], Number(info.duration) || 0);
      timeline.loadMedia(media);
      showHudNow();

      const resumeSec = media.resume && media.resume.position > 3 ? media.resume.position : 0;

      if (media.isNetwork) {
        setBadge("Live Stream", "ready");
        subStatusLabel.textContent = "Network URL";
        timeline.play().catch(() => {});
        return;
      }

      if (media.subtitle && media.subtitle.content) {
        loadSubtitleText(media.subtitle);
      } else {
        await engageLookahead(media, resumeSec);
      }

      if (resumeSec > 0) {
        timeline.currentTime = resumeSec;
        resumeText.textContent = `Resumed at ${formatTime(resumeSec)}`;
        resumeBanner.classList.remove("ds-hidden");
        setTimeout(() => resumeBanner.classList.add("ds-hidden"), 7000);
      }

      timeline.play().catch(() => {});
    }

    // ================================================================
    // IPC Listeners
    // ================================================================
    api.onLookaheadProgress((info) => {
      if (!info) return;
      if (info.status === "downloading" || info.status === "loading") {
        setBadge("Loading AI…", "working");
        overlay.showReplayBanner(info.message || "Preparing Parakeet TDT 0.6B v2…");
        subStatusLabel.textContent = info.message || "";
      } else if (info.status === "transcribing") {
        subStatusLabel.textContent = info.message || "";
      } else if (info.status === "done") {
        lookaheadBar.style.width = "100%";
        setBadge("0ms", "ready");
        subStatusLabel.textContent = info.message || "Subtitles ready";
      } else if (info.status === "error") {
        showOsd(info.message || "Look-ahead ASR error", 3500);
      }
    });

    api.onLookaheadCues((payload) => {
      if (!payload || !Array.isArray(payload.cues)) return;
      const pct = Math.round((payload.completedChunks / Math.max(1, payload.totalChunks)) * 100);
      lookaheadBar.style.width = `${pct}%`;
      setBadge(payload.isComplete ? "0ms" : `0ms (${pct}%)`, "ready");
      applyCuesArray(
        payload.cues,
        payload.isComplete
          ? `${payload.cues.length} lines cached`
          : `${payload.cues.length} lines (${payload.completedChunks}/${payload.totalChunks})`
      );
    });

    api.onVocabUpdated((vocab) => {
      vocabTracker.setVocab(vocab || {});
      renderCurrentCue(true);
    });

    api.onSyncStatus((meta) => {
      const count = (meta && meta.wordCount) || Object.keys(vocabTracker.getVocab()).length;
      syncBtn.textContent = `Synced (${count})`;
      syncBtn.classList.add("dsp-synced");
      showOsd(`Synced ${count} words with Chrome`);
      setTimeout(() => {
        syncBtn.textContent = "Sync Extension";
        syncBtn.classList.remove("dsp-synced");
      }, 2500);
    });

    // ================================================================
    // Transport, Scrubber Hover Tooltip & Video Events
    // ================================================================
    function updateTransport() {
      const t = timeline.currentTime;
      const d = timeline.duration;
      currentTimeLabel.textContent = formatTime(t);
      durationLabel.textContent = formatTime(d);
      if (!userScrubbing && d > 0) {
        const pct = Math.min(100, Math.max(0, (t / d) * 100));
        seekBar.value = String(Math.round(pct * 10));
        scrubProgress.style.width = `${pct}%`;
        scrubThumb.style.left = `${pct}%`;
      }
      const isPaused = timeline.paused;
      playIconSvg.classList.toggle("ds-hidden", !isPaused);
      pauseIconSvg.classList.toggle("ds-hidden", isPaused);
      document.body.classList.toggle("dsp-paused", isPaused);
    }

    videoEl.addEventListener("timeupdate", () => {
      updateTransport();
      renderCurrentCue(false);

      const now = Date.now();
      if (currentMedia && !currentMedia.isNetwork && now - lastResumeSavedAt >= 3000) {
        lastResumeSavedAt = now;
        api.saveResume(
          currentMedia.filePath,
          timeline.currentTime,
          timeline.duration,
          timeline.audioTrackIndex
        );
      }
    });
    videoEl.addEventListener("loadedmetadata", updateTransport);
    videoEl.addEventListener("play", () => {
      historyBrowseIdx = -1;
      updateTransport();
      renderCurrentCue(true);
      scheduleHudHide();
    });
    videoEl.addEventListener("pause", () => {
      updateTransport();
      updateHistoryUi();
      showHudNow();
      if (currentMedia && !currentMedia.isNetwork) {
        api.saveResume(
          currentMedia.filePath,
          timeline.currentTime,
          timeline.duration,
          timeline.audioTrackIndex
        );
      }
    });
    videoEl.addEventListener("ended", async () => {
      updateTransport();
      showHudNow();
      if (autoNextCheck.checked && playlistIdx >= 0 && playlistIdx + 1 < playlist.length) {
        playlistIdx += 1;
        const nextItem = playlist[playlistIdx];
        const media = await api.openVideoPath(nextItem.filePath);
        await handleOpenedMedia(media, { preservePlaylist: true });
        return;
      }
      if (!summaryShownForVideo && sessionWords.size > 0) {
        summaryShownForVideo = true;
        openSummary();
      }
    });

    // Click stage to toggle play/pause (or close open popovers first)
    videoViewport.addEventListener("click", () => {
      if (anyPopoverOpen()) {
        closeAllPopovers();
        playlistDrawer.classList.add("ds-hidden");
        playlistToggleBtn.classList.remove("dsp-active");
        document.body.classList.remove("dsp-playlist-open");
        scheduleHudHide();
        return;
      }
      if (!currentMedia) return;
      if (timeline.paused) timeline.play().catch(() => {});
      else timeline.pause();
    });
    videoViewport.addEventListener("dblclick", () => {
      if (currentMedia) api.toggleFullscreen();
    });

    stage.addEventListener("mousemove", () => {
      if (currentMedia) showHudNow();
    });

    // Interactive Scrubber + Chapter Hover Tooltip
    scrubberWrap.addEventListener("mousemove", (e) => {
      const d = timeline.duration;
      if (d <= 0) return;
      const rect = scrubberWrap.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const hoverSec = ratio * d;
      const chapters = (currentMedia && currentMedia.info && currentMedia.info.chapters) || [];
      let chTitle = "";
      for (const ch of chapters) {
        if (ch.startTime <= hoverSec + 0.25) chTitle = ch.title || "";
      }
      scrubTooltip.textContent = chTitle ? `${formatTime(hoverSec)} · ${chTitle}` : formatTime(hoverSec);
      const clampedPx = Math.min(rect.width - 48, Math.max(48, ratio * rect.width));
      scrubTooltip.style.left = `${clampedPx}px`;
      scrubTooltip.classList.remove("ds-hidden");
    });
    scrubberWrap.addEventListener("mouseleave", () => {
      scrubTooltip.classList.add("ds-hidden");
    });

    seekBar.addEventListener("input", () => {
      userScrubbing = true;
      const d = timeline.duration;
      const pct = Number(seekBar.value) / 10;
      scrubProgress.style.width = `${pct}%`;
      scrubThumb.style.left = `${pct}%`;
      if (d > 0) currentTimeLabel.textContent = formatTime((pct / 100) * d);
    });
    seekBar.addEventListener("change", () => {
      userScrubbing = false;
      const d = timeline.duration;
      if (d > 0) {
        timeline.currentTime = (Number(seekBar.value) / 1000) * d;
        renderCurrentCue(true);
      }
    });

    // ================================================================
    // Drag & Drop + File / Network Stream Actions
    // ================================================================
    stage.addEventListener("dragover", (e) => {
      e.preventDefault();
      stage.classList.add("dsp-dragover");
    });
    stage.addEventListener("dragleave", () => stage.classList.remove("dsp-dragover"));
    stage.addEventListener("drop", async (e) => {
      e.preventDefault();
      stage.classList.remove("dsp-dragover");
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (files.length === 0) return;
      const paths = files.map((f) => api.getPathForFile(f)).filter(Boolean);
      if (paths.length === 0) return;

      const videoPaths = paths.filter((p) => !/\.(srt|vtt)$/i.test(p));
      if (videoPaths.length > 0) {
        const media = await api.openVideoPath(videoPaths[0]);
        const customPlaylist =
          videoPaths.length > 1
            ? videoPaths.map((p) => ({ filePath: p, fileName: p.split(/[\\/]/).pop() }))
            : null;
        await handleOpenedMedia(media, { customPlaylist });
      }
    });

    async function pickAndOpenVideos() {
      const res = await api.pickVideos();
      if (!res || !res.first) return;
      const customPlaylist =
        res.selectedPaths && res.selectedPaths.length > 1 ? res.selectedPaths : null;
      await handleOpenedMedia(res.first, { customPlaylist });
    }
    openVideoBtn.addEventListener("click", pickAndOpenVideos);
    dropOpenBtn.addEventListener("click", pickAndOpenVideos);

    function openUrlPopover() {
      togglePopover(urlPanel, openUrlBtn, () => setTimeout(() => networkUrlInput.focus(), 20));
    }
    openUrlBtn.addEventListener("click", openUrlPopover);
    dropUrlBtn.addEventListener("click", openUrlPopover);
    closeUrlBtn.addEventListener("click", () => closeAllPopovers());

    async function launchNetworkUrl() {
      const url = networkUrlInput.value.trim();
      if (!url) return;
      const media = await api.openNetworkStream(url);
      closeAllPopovers();
      await handleOpenedMedia(media);
    }
    playUrlBtn.addEventListener("click", launchNetworkUrl);
    networkUrlInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") launchNetworkUrl();
    });

    // Playlist Drawer
    playlistToggleBtn.addEventListener("click", () => {
      closeAllPopovers();
      const hidden = playlistDrawer.classList.toggle("ds-hidden");
      playlistToggleBtn.classList.toggle("dsp-active", !hidden);
      document.body.classList.toggle("dsp-playlist-open", !hidden);
      if (!hidden) showHudNow();
      else scheduleHudHide();
    });
    closePlaylistBtn.addEventListener("click", () => {
      playlistDrawer.classList.add("ds-hidden");
      playlistToggleBtn.classList.remove("dsp-active");
      document.body.classList.remove("dsp-playlist-open");
      scheduleHudHide();
    });
    autoNextCheck.addEventListener("change", async () => {
      settings = await api.saveSettings({ autoNextEpisode: autoNextCheck.checked });
    });

    prevEpBtn.addEventListener("click", async () => {
      if (playlistIdx <= 0) return;
      playlistIdx -= 1;
      const media = await api.openVideoPath(playlist[playlistIdx].filePath);
      await handleOpenedMedia(media, { preservePlaylist: true });
    });
    nextEpBtn.addEventListener("click", async () => {
      if (playlistIdx < 0 || playlistIdx >= playlist.length - 1) return;
      playlistIdx += 1;
      const media = await api.openVideoPath(playlist[playlistIdx].filePath);
      await handleOpenedMedia(media, { preservePlaylist: true });
    });

    startOverBtn.addEventListener("click", () => {
      resumeBanner.classList.add("ds-hidden");
      timeline.currentTime = 0;
      renderCurrentCue(true);
    });
    dismissResumeBtn.addEventListener("click", () => resumeBanner.classList.add("ds-hidden"));

    // Popover Triggers
    tracksToggleBtn.addEventListener("click", () => {
      renderTracksMenu();
      togglePopover(tracksPanel, tracksToggleBtn);
    });
    chaptersToggleBtn.addEventListener("click", () => {
      const ch = (currentMedia && currentMedia.info && currentMedia.info.chapters) || [];
      renderChaptersUi(ch, timeline.duration);
      togglePopover(chaptersPanel, chaptersToggleBtn);
    });
    immersionToggleBtn.addEventListener("click", () => {
      togglePopover(immersionPanel, immersionToggleBtn);
    });
    eqToggleBtn.addEventListener("click", () => {
      togglePopover(eqPanel, eqToggleBtn);
    });

    // Language Immersion, 2-Picker Any-to-Any Switcher & Context Aligner Actions
    sourceLangSelect.addEventListener("change", async () => {
      const nextSrc = sourceLangSelect.value;
      let nextTgt = targetLangSelect.value;
      if (nextSrc === nextTgt) {
        nextTgt = nextSrc === "en" ? "de" : "en";
      }
      await switchLanguagePair(nextSrc, nextTgt);
    });
    targetLangSelect.addEventListener("change", async () => {
      let nextSrc = sourceLangSelect.value;
      const nextTgt = targetLangSelect.value;
      if (nextSrc === nextTgt) {
        nextSrc = nextTgt === "en" ? "de" : "en";
      }
      await switchLanguagePair(nextSrc, nextTgt);
    });
    swapLangBtn.addEventListener("click", async () => {
      await switchLanguagePair(targetLangSelect.value, sourceLangSelect.value);
    });

    async function applyHindustaniScript(sc) {
      const next = sc || "native";
      const keepPct = Number(settings.immersionPercent) || 20;
      settings.hindustaniScript = next;
      updateScriptAndAsrUi();
      lastCueKey = "";
      renderCurrentCue(true);
      settings = { ...(await api.saveSettings({ hindustaniScript: next })), immersionPercent: keepPct };
    }

    scriptBtns.forEach((btn) => {
      btn.addEventListener("click", async () => {
        await applyHindustaniScript(btn.dataset.script || "native");
        showOsd(`Script: ${btn.textContent}`);
      });
    });

    alignerBtns.forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mode = btn.dataset.aligner || "heuristic";
        updateAlignerUi(mode);
        settings = await api.saveSettings({ contextAlignerMode: mode });
        showOsd(`Context WSD: ${btn.textContent}`);
        if (mode !== "heuristic") triggerContextAlignmentIfEnabled();
      });
    });

    ollamaModelInput.addEventListener("change", async () => {
      settings = await api.saveSettings({ ollamaModel: ollamaModelInput.value.trim() || "qwen2.5:3b" });
    });
    llmApiKeyInput.addEventListener("change", async () => {
      settings = await api.saveSettings({ llmApiKey: llmApiKeyInput.value.trim() });
    });
    runAlignBtn.addEventListener("click", async () => {
      settings = await api.saveSettings({
        contextAlignerMode: "ollama",
        ollamaModel: ollamaModelInput.value.trim() || "qwen2.5:3b",
      });
      await triggerContextAlignmentIfEnabled();
    });
    runAlignCloudBtn.addEventListener("click", async () => {
      settings = await api.saveSettings({
        contextAlignerMode: "openai",
        llmApiKey: llmApiKeyInput.value.trim(),
      });
      await triggerContextAlignmentIfEnabled();
    });

    immersionSlider.addEventListener("input", () => {
      const pct = Math.min(100, Math.max(1, Number(immersionSlider.value) || 20));
      settings.immersionPercent = pct;
      updateImmersionUi(pct);
      renderCurrentCue(true);
    });
    immersionSlider.addEventListener("change", async () => {
      settings = await api.saveSettings({ immersionPercent: Number(immersionSlider.value) || 20 });
    });

    quizBtns.forEach((btn) => {
      btn.addEventListener("click", async () => {
        const val = Number(btn.dataset.quiz) || 0;
        updateSegmented(quizBtns, "quiz", val);
        settings = await api.saveSettings({ quizIntervalMinutes: val });
        quizTimer.setIntervalMinutes(val);
        showOsd(val > 0 ? `Quiz every ${val} min` : "Quizzes Off");
      });
    });

    deviceBtns.forEach((btn) => {
      btn.addEventListener("click", async () => {
        const val = btn.dataset.device || "cpu";
        updateSegmented(deviceBtns, "device", val);
        settings = await api.saveSettings({ asrDevice: val });
        showOsd(`Look-Ahead ASR: ${val.toUpperCase()}`);
      });
    });

    summaryBtn.addEventListener("click", openSummary);
    syncBtn.addEventListener("click", async () => {
      const res = await api.syncNow();
      if (res && res.vocab) {
        vocabTracker.setVocab(res.vocab);
        renderCurrentCue(true);
      }
    });

    // Playback Speed, Aspect, EQ & Snapshot Actions
    speedBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const r = Number(btn.dataset.speed) || 1;
        timeline.playbackRate = r;
        updateSegmented(speedBtns, "speed", r);
        showOsd(`Speed ${r}×`);
      });
    });

    aspectBtns.forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mode = btn.dataset.aspect || "fit";
        applyAspectMode(mode);
        settings = await api.saveSettings({ aspectMode: mode });
        showOsd(`Aspect: ${btn.textContent}`);
      });
    });

    eqPresetBtns.forEach((btn) => {
      btn.addEventListener("click", async () => {
        const preset = btn.dataset.preset || "flat";
        const bands = EQ_PRESETS[preset] || EQ_PRESETS.flat;
        updateSegmented(eqPresetBtns, "preset", preset);
        updateEqSlidersUi(bands);
        audioDsp.setAllBands(bands);
        settings = await api.saveSettings({ eqPreset: preset, eqBands: bands.slice() });
        showOsd(`EQ: ${btn.textContent}`);
      });
    });

    eqSliders.forEach((sl) => {
      sl.addEventListener("input", async () => {
        const idx = Number(sl.dataset.band);
        const db = Number(sl.value);
        const valEl = document.querySelector(`[data-band-val="${idx}"]`);
        if (valEl) valEl.textContent = `${db > 0 ? "+" : ""}${db}`;
        audioDsp.setBandGain(idx, db);
        updateSegmented(eqPresetBtns, "preset", "custom");
        const curBands = eqSliders.map((s) => Number(s.value));
        settings = await api.saveSettings({ eqPreset: "custom", eqBands: curBands });
      });
    });

    resetEqBtn.addEventListener("click", async () => {
      const flat = [0, 0, 0, 0, 0];
      updateSegmented(eqPresetBtns, "preset", "flat");
      updateEqSlidersUi(flat);
      audioDsp.setAllBands(flat);
      applyAspectMode("fit");
      settings = await api.saveSettings({ eqPreset: "flat", eqBands: flat, aspectMode: "fit" });
      showOsd("EQ & Aspect Reset");
    });

    snapshotBtn.addEventListener("click", async () => {
      if (!videoEl.videoWidth || !videoEl.videoHeight) return;
      const canvas = document.createElement("canvas");
      canvas.width = videoEl.videoWidth;
      canvas.height = videoEl.videoHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      const res = await api.saveSnapshot(
        canvas.toDataURL("image/png"),
        currentMedia ? currentMedia.fileName : "frame"
      );
      if (res && res.ok) {
        closeAllPopovers();
        showOsd("Snapshot saved (.png)", 2200);
      }
    });

    // Subtitles Load / Export / Sync Offset
    loadSubBtn.addEventListener("click", async () => {
      const res = await api.pickSubtitle();
      if (res && res.ok) {
        activeSubKey = "direct";
        loadSubtitleText(res);
        renderTracksMenu();
        showOsd(`Loaded ${res.fileName}`);
      }
    });

    exportSrtBtn.addEventListener("click", async () => {
      if (!srtAdapter.cues || srtAdapter.cues.length === 0) return;
      const res = await api.exportSrt(
        currentMedia ? currentMedia.filePath : "",
        srtAdapter.cues
      );
      if (res && res.ok) {
        showOsd("Subtitles exported (.srt)", 2000);
      }
    });

    offsetMinusBtn.addEventListener("click", () => {
      subtitleOffset = Math.round((subtitleOffset - 0.25) * 100) / 100;
      updateOffsetUi();
      renderCurrentCue(true);
      showOsd(`Subtitle Sync ${offsetReadout.textContent}`);
    });
    offsetPlusBtn.addEventListener("click", () => {
      subtitleOffset = Math.round((subtitleOffset + 0.25) * 100) / 100;
      updateOffsetUi();
      renderCurrentCue(true);
      showOsd(`Subtitle Sync ${offsetReadout.textContent}`);
    });

    // Transport Buttons
    playPauseBtn.addEventListener("click", () => {
      if (!currentMedia) return;
      if (timeline.paused) timeline.play().catch(() => {});
      else timeline.pause();
    });
    back5Btn.addEventListener("click", () => {
      timeline.currentTime = Math.max(0, timeline.currentTime - 5);
      renderCurrentCue(true);
      showOsd("-5s");
    });
    fwd5Btn.addEventListener("click", () => {
      timeline.currentTime = timeline.currentTime + 5;
      renderCurrentCue(true);
      showOsd("+5s");
    });

    muteBtn.addEventListener("click", () => {
      const cur = Number(volumeSlider.value) || 0;
      if (cur > 0) {
        preMuteVol = cur;
        updateVolumeUi(0);
        audioDsp.setVolume(0);
        showOsd("Muted");
      } else {
        const restore = preMuteVol > 0 ? preMuteVol : 1.0;
        updateVolumeUi(restore);
        audioDsp.setVolume(restore);
        showOsd(`Volume ${Math.round(restore * 100)}%`);
      }
    });

    volumeSlider.addEventListener("input", () => {
      const val = Number(volumeSlider.value);
      updateVolumeUi(val);
      audioDsp.setVolume(val);
    });
    volumeSlider.addEventListener("change", async () => {
      const val = Number(volumeSlider.value);
      settings = await api.saveSettings({ volume: val });
      showOsd(`Volume ${Math.round(val * 100)}%`);
    });

    fullscreenBtn.addEventListener("click", () => api.toggleFullscreen());

    // Caption History Arrows
    prevCueBtn.addEventListener("click", () => {
      const total = (srtAdapter.cues || []).length;
      if (total === 0) return;
      const cur = historyBrowseIdx >= 0 ? historyBrowseIdx : findCueIndexAtTime(timeline.currentTime);
      if (cur > 0) {
        historyBrowseIdx = cur - 1;
        renderCurrentCue(true);
      }
    });
    nextCueBtn.addEventListener("click", () => {
      const total = (srtAdapter.cues || []).length;
      if (historyBrowseIdx < 0) return;
      const liveIdx = findCueIndexAtTime(timeline.currentTime);
      if (historyBrowseIdx + 1 < total && historyBrowseIdx + 1 <= Math.max(liveIdx, 0)) {
        historyBrowseIdx += 1;
      } else {
        historyBrowseIdx = -1;
      }
      renderCurrentCue(true);
    });
    jumpCueBtn.addEventListener("click", () => {
      if (historyBrowseIdx >= 0 && srtAdapter.cues[historyBrowseIdx]) {
        const target = srtAdapter.cues[historyBrowseIdx].startTime;
        historyBrowseIdx = -1;
        timeline.currentTime = target;
        renderCurrentCue(true);
      }
    });
    backLiveBtn.addEventListener("click", () => {
      historyBrowseIdx = -1;
      renderCurrentCue(true);
    });

    // Keyboard Shortcuts
    document.addEventListener("keydown", (e) => {
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        if (e.key === "Escape") {
          closeAllPopovers();
          e.target.blur();
        }
        return;
      }
      if (quizModal.isOpen || summaryModal.isOpen) return;

      if ((e.ctrlKey || e.metaKey) && (e.key === "o" || e.key === "O")) {
        e.preventDefault();
        pickAndOpenVideos();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "u" || e.key === "U")) {
        e.preventDefault();
        openUrlPopover();
        return;
      }
      if (e.key === "Escape") {
        closeAllPopovers();
        playlistDrawer.classList.add("ds-hidden");
        playlistToggleBtn.classList.remove("dsp-active");
        document.body.classList.remove("dsp-playlist-open");
        return;
      }

      if (!currentMedia) return;

      if (e.code === "Space") {
        e.preventDefault();
        if (timeline.paused) timeline.play().catch(() => {});
        else timeline.pause();
      } else if (e.shiftKey && (e.code === "ArrowLeft" || e.code === "ArrowRight")) {
        const chapters = (currentMedia.info && currentMedia.info.chapters) || [];
        if (chapters.length > 0) {
          e.preventDefault();
          const t = timeline.currentTime;
          if (e.code === "ArrowRight") {
            const next = chapters.find((c) => c.startTime > t + 1);
            if (next) {
              timeline.currentTime = next.startTime;
              showOsd(next.title || "Next Chapter");
            }
          } else {
            const prevs = chapters.filter((c) => c.startTime < t - 2);
            if (prevs.length > 0) {
              const target = prevs[prevs.length - 1];
              timeline.currentTime = target.startTime;
              showOsd(target.title || "Previous Chapter");
            }
          }
          renderCurrentCue(true);
        }
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        timeline.currentTime = Math.max(0, timeline.currentTime - 5);
        renderCurrentCue(true);
        showOsd("-5s");
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        timeline.currentTime = timeline.currentTime + 5;
        renderCurrentCue(true);
        showOsd("+5s");
      } else if (e.code === "ArrowUp") {
        e.preventDefault();
        const nextVol = Math.min(2.0, Math.round((Number(volumeSlider.value) + 0.1) * 100) / 100);
        updateVolumeUi(nextVol);
        audioDsp.setVolume(nextVol);
        showOsd(`Volume ${Math.round(nextVol * 100)}%`);
      } else if (e.code === "ArrowDown") {
        e.preventDefault();
        const nextVol = Math.max(0, Math.round((Number(volumeSlider.value) - 0.1) * 100) / 100);
        updateVolumeUi(nextVol);
        audioDsp.setVolume(nextVol);
        showOsd(`Volume ${Math.round(nextVol * 100)}%`);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        api.toggleFullscreen();
      }
    });

    // Debug & Automated Verification Hooks
    window.__dsPlayerDebug = {
      timeline,
      srtAdapter,
      replacer,
      audioDsp,
      quizModal,
      summaryModal,
      openSummary,
      renderCurrentCue,
      openVideo: async (filePath) => {
        const media = await api.openVideoPath(filePath);
        await handleOpenedMedia(media);
        return media;
      },
      togglePlaylist: () => playlistToggleBtn.click(),
      toggleTracks: () => tracksToggleBtn.click(),
      toggleChapters: () => chaptersToggleBtn.click(),
      toggleImmersion: () => immersionToggleBtn.click(),
      toggleEq: () => eqToggleBtn.click(),
      openUrlPanel: () => openUrlPopover(),
      closeAllPopovers: () => closeAllPopovers(),
      setVolumeBoost: (v) => {
        updateVolumeUi(v);
        audioDsp.setVolume(v);
      },
      setEqPreset: (p) => {
        const btn = eqPresetBtns.find((b) => b.dataset.preset === p);
        if (btn) btn.click();
      },
      setAspect: (a) => {
        const btn = aspectBtns.find((b) => b.dataset.aspect === a);
        if (btn) btn.click();
      },
      setLanguagePair: (src, tgt) => switchLanguagePair(src, tgt),
      getLanguagePair: () => activePairId,
      setHindustaniScript: (sc) => applyHindustaniScript(sc),
      getState: () => ({
        currentTime: timeline.currentTime,
        duration: timeline.duration,
        paused: timeline.paused,
        cueCount: (srtAdapter.cues || []).length,
        badge: latencyBadge.textContent,
        pairId: activePairId,
        subtitleDir: overlay.subtitleBox.getAttribute("dir") || "ltr",
        dePillText: dePillText.textContent,
        audioTrackCount: ((currentMedia && currentMedia.info && currentMedia.info.audioTracks) || []).length,
        subTrackCount: subTrackList.children.length,
        chapterCount: ((currentMedia && currentMedia.info && currentMedia.info.chapters) || []).length,
        playlistCount: playlist.length,
        volumeText: volumeReadout.textContent,
      }),
    };

    if (initData.initialVideoPath) {
      const media = await api.openVideoPath(initData.initialVideoPath);
      await handleOpenedMedia(media);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
