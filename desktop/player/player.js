(function () {
  "use strict";

  const DS = window.DeutschStream || {};
  const api = window.dsPlayer;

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

  /**
   * Thin facade over <video> supporting native MP4/WebM seeking, MKV virtual offset seeking,
   * live Audio Track switching, and network stream playback!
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

  const desktopStorageAdapter = {
    async get(keys) {
      const out = {};
      if (keys.includes("vocab")) out.vocab = await api.getVocab();
      return out;
    },
    async set(obj) {
      if (obj && obj.vocab) await api.saveVocab(obj.vocab);
    },
  };

  async function init() {
    const initData = await api.loadInit();
    let settings = initData.settings || {
      enabled: true,
      immersionPercent: 20,
      quizIntervalMinutes: 5,
      asrDevice: "cpu",
      autoNextEpisode: true,
      volume: 1.0,
      eqPreset: "flat",
      eqBands: [0, 0, 0, 0, 0],
      aspectMode: "fit",
    };

    const videoEl = document.getElementById("videoEl");
    const videoViewport = document.getElementById("videoViewport");
    const audioDsp = new AudioBoostEqChain(videoEl);
    const timeline = new MediaTimelineController(videoEl);
    const overlay = new PlayerOverlayAdapter();
    const srtAdapter = new DS.SrtVttAdapter();
    const replacer = new DS.ReplacerEngine(initData.dictionary || {}, initData.lemmaMap || {});
    const vocabTracker = new DS.VocabTracker(desktopStorageAdapter);
    vocabTracker.setVocab(initData.vocab || {});

    const stage = document.getElementById("stage");
    const dropZone = document.getElementById("dropZone");
    const dropOpenBtn = document.getElementById("dropOpenBtn");
    const dropUrlBtn = document.getElementById("dropUrlBtn");
    const openVideoBtn = document.getElementById("openVideoBtn");
    const openUrlBtn = document.getElementById("openUrlBtn");
    const playlistToggleBtn = document.getElementById("playlistToggleBtn");
    const loadSubBtn = document.getElementById("loadSubBtn");
    const exportSrtBtn = document.getElementById("exportSrtBtn");
    const latencyBadge = document.getElementById("latencyBadge");
    const immersionSlider = document.getElementById("immersionSlider");
    const sliderReadout = document.getElementById("sliderReadout");
    const quizSelect = document.getElementById("quizSelect");
    const deviceSelect = document.getElementById("deviceSelect");
    const eqToggleBtn = document.getElementById("eqToggleBtn");
    const snapshotBtn = document.getElementById("snapshotBtn");
    const syncBtn = document.getElementById("syncBtn");
    const summaryBtn = document.getElementById("summaryBtn");

    const urlPanel = document.getElementById("urlPanel");
    const networkUrlInput = document.getElementById("networkUrlInput");
    const playUrlBtn = document.getElementById("playUrlBtn");
    const closeUrlBtn = document.getElementById("closeUrlBtn");

    const eqPanel = document.getElementById("eqPanel");
    const eqPresetSelect = document.getElementById("eqPresetSelect");
    const aspectSelect = document.getElementById("aspectSelect");
    const resetEqBtn = document.getElementById("resetEqBtn");
    const closeEqBtn = document.getElementById("closeEqBtn");
    const eqSliders = Array.from(document.querySelectorAll(".dsp-eq-slider"));

    const playlistDrawer = document.getElementById("playlistDrawer");
    const playlistCount = document.getElementById("playlistCount");
    const playlistItemsEl = document.getElementById("playlistItems");
    const autoNextCheck = document.getElementById("autoNextCheck");

    const resumeBanner = document.getElementById("resumeBanner");
    const resumeText = document.getElementById("resumeText");
    const startOverBtn = document.getElementById("startOverBtn");
    const dismissResumeBtn = document.getElementById("dismissResumeBtn");

    const seekBar = document.getElementById("seekBar");
    const lookaheadBar = document.getElementById("lookaheadBar");
    const chapterMarkers = document.getElementById("chapterMarkers");
    const currentTimeLabel = document.getElementById("currentTimeLabel");
    const durationLabel = document.getElementById("durationLabel");
    const prevEpBtn = document.getElementById("prevEpBtn");
    const playPauseBtn = document.getElementById("playPauseBtn");
    const nextEpBtn = document.getElementById("nextEpBtn");
    const back5Btn = document.getElementById("back5Btn");
    const fwd5Btn = document.getElementById("fwd5Btn");
    const speedSelect = document.getElementById("speedSelect");
    const volumeSlider = document.getElementById("volumeSlider");
    const volumeReadout = document.getElementById("volumeReadout");
    const fileTitleLabel = document.getElementById("fileTitleLabel");
    const subStatusLabel = document.getElementById("subStatusLabel");
    const audioTrackSelect = document.getElementById("audioTrackSelect");
    const subTrackSelect = document.getElementById("subTrackSelect");
    const chapterSelect = document.getElementById("chapterSelect");
    const offsetMinusBtn = document.getElementById("offsetMinusBtn");
    const offsetPlusBtn = document.getElementById("offsetPlusBtn");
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
    let playlist = []; // Array<{ filePath, fileName }>
    let playlistIdx = -1;
    const sessionWords = new Map();

    function setBadge(text, state) {
      latencyBadge.textContent = text;
      latencyBadge.className = `dsp-badge dsp-badge-${state || "idle"}`;
    }

    function applyAspectMode(mode) {
      const m = mode || "fit";
      videoViewport.className = `dsp-video-viewport dsp-aspect-${m.replace(":", "-")}`;
      aspectSelect.value = m;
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
        if (valEl) valEl.textContent = `${db > 0 ? "+" : ""}${db}dB`;
      });
    }

    function hydrateControls() {
      const pct = Math.min(100, Math.max(1, Number(settings.immersionPercent) || 20));
      immersionSlider.value = String(pct);
      sliderReadout.textContent = `${pct}%`;
      quizSelect.value = String(settings.quizIntervalMinutes ?? 5);
      deviceSelect.value = settings.asrDevice || "cpu";
      autoNextCheck.checked = settings.autoNextEpisode !== false;

      const vol = Math.min(2.0, Math.max(0, Number(settings.volume ?? 1.0)));
      updateVolumeUi(vol);
      audioDsp.setVolume(vol);

      eqPresetSelect.value = settings.eqPreset || "flat";
      const bands = Array.isArray(settings.eqBands) ? settings.eqBands : [0, 0, 0, 0, 0];
      updateEqSlidersUi(bands);
      if (bands.some((b) => b !== 0)) audioDsp.setAllBands(bands);

      applyAspectMode(settings.aspectMode || "fit");
    }
    hydrateControls();

    const summaryModal = new DS.VideoSummaryModal({
      video: timeline,
      overlay,
      onOpen: () => quizTimer.setSuspended(true),
      onClose: () => quizTimer.setSuspended(false),
    });

    const quizModal = new DS.QuizModalController({
      video: timeline,
      overlay,
      replacer,
      vocabTracker,
      onQuizStart: () => quizTimer.setSuspended(true),
      onQuizEnd: () => quizTimer.setSuspended(false),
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

    function openSummary() {
      if (quizModal.isOpen) return;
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
      const result = replacer.processCue(cue.text, {
        immersionPercent: settings.immersionPercent,
        vocab: vocabTracker.getVocab(),
        cue,
        recordRecent: Boolean(record),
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
      if (!settings.enabled) {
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

    function renderPlaylistUi() {
      playlistCount.textContent = String(playlist.length);
      prevEpBtn.disabled = playlistIdx <= 0;
      nextEpBtn.disabled = playlistIdx < 0 || playlistIdx >= playlist.length - 1;
      playlistItemsEl.replaceChildren();

      playlist.forEach((item, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `dsp-pl-item${idx === playlistIdx ? " active" : ""}`;
        const num = document.createElement("span");
        num.textContent = `${idx + 1}.`;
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

    function populateTracksAndChapters(media) {
      const info = (media && media.info) || {};
      const audioTracks = Array.isArray(info.audioTracks) ? info.audioTracks : [];
      const subTracks = Array.isArray(info.subtitleTracks) ? info.subtitleTracks : [];
      const chapters = Array.isArray(info.chapters) ? info.chapters : [];

      // Audio Track Dropdown
      audioTrackSelect.replaceChildren();
      if (audioTracks.length > 1) {
        audioTracks.forEach((t) => {
          const opt = document.createElement("option");
          opt.value = String(t.index);
          const lang = t.language ? t.language.toUpperCase() : `TRK ${t.index + 1}`;
          opt.textContent = `🔊 ${t.title || lang}${t.channels ? ` (${t.channels})` : ""}`;
          audioTrackSelect.appendChild(opt);
        });
        audioTrackSelect.value = String(media.audioTrackIndex || 0);
        audioTrackSelect.classList.remove("ds-hidden");
      } else {
        audioTrackSelect.classList.add("ds-hidden");
      }

      // Subtitle Track Dropdown (Embedded tracks + AI Look-Ahead + Off)
      subTrackSelect.replaceChildren();
      if (!media.isNetwork) {
        subTracks.forEach((s) => {
          const opt = document.createElement("option");
          opt.value = `sub:${s.index}`;
          const lang = s.language ? s.language.toUpperCase() : `Sub ${s.index + 1}`;
          opt.textContent = s.isBitmap
            ? `CC ${s.title || lang} [PGS → AI]`
            : `CC ${s.title || lang} (${s.codec})`;
          subTrackSelect.appendChild(opt);
        });
        const aiOpt = document.createElement("option");
        aiOpt.value = "ai";
        aiOpt.textContent = "CC AI Look-Ahead (0ms)";
        subTrackSelect.appendChild(aiOpt);

        const offOpt = document.createElement("option");
        offOpt.value = "off";
        offOpt.textContent = "CC Off";
        subTrackSelect.appendChild(offOpt);

        if (media.subtitle && media.subtitle.source === "embedded-ffmpeg") {
          const firstText = subTracks.find((s) => !s.isBitmap);
          subTrackSelect.value = firstText ? `sub:${firstText.index}` : "ai";
        } else {
          subTrackSelect.value = "ai";
        }
        subTrackSelect.classList.remove("ds-hidden");
      } else {
        subTrackSelect.classList.add("ds-hidden");
      }

      // MKV Chapters Dropdown + Seekbar Tick Marks
      chapterSelect.replaceChildren();
      chapterMarkers.replaceChildren();
      if (chapters.length > 0) {
        const dur = Number(info.duration) || 0;
        chapters.forEach((ch) => {
          const opt = document.createElement("option");
          opt.value = String(ch.startTime);
          opt.textContent = `⚑ ${ch.title || `Ch ${ch.index + 1}`} (${formatTime(ch.startTime)})`;
          chapterSelect.appendChild(opt);

          if (dur > 0 && ch.startTime > 0 && ch.startTime < dur) {
            const tick = document.createElement("span");
            tick.className = "dsp-chapter-tick";
            tick.style.left = `${(ch.startTime / dur) * 100}%`;
            tick.title = `${ch.title} (${formatTime(ch.startTime)})`;
            chapterMarkers.appendChild(tick);
          }
        });
        chapterSelect.classList.remove("ds-hidden");
      } else {
        chapterSelect.classList.add("ds-hidden");
      }
    }

    function applyCuesArray(cues, sourceLabel) {
      srtAdapter.cues = (cues || []).slice().sort((a, b) => a.startTime - b.startTime);
      exportSrtBtn.disabled = srtAdapter.cues.length === 0;
      if (sourceLabel) subStatusLabel.textContent = sourceLabel;
      renderCurrentCue(true);
    }

    function loadSubtitleText(subPayload) {
      if (!subPayload || !subPayload.content) return;
      const cues = srtAdapter.loadText(subPayload.content);
      exportSrtBtn.disabled = cues.length === 0;
      historyBrowseIdx = -1;
      lastCueKey = "";
      lookaheadBar.style.width = "100%";

      const labelMap = {
        sibling: `0ms • Sibling SRT (${cues.length} lines)`,
        "embedded-ffmpeg": `0ms • Embedded Track (${cues.length} lines)`,
        "cached-asr": `0ms • Cached Transcript (${cues.length} lines)`,
        direct: `0ms • ${subPayload.fileName} (${cues.length} lines)`,
      };
      setBadge("0ms Locked", "ready");
      subStatusLabel.textContent = labelMap[subPayload.source] || `0ms • ${cues.length} lines`;
      renderCurrentCue(true);
    }

    async function engageLookahead(media, startAtSec) {
      if (!media || media.isNetwork) return;
      setBadge("Pre-Transcribing...", "working");
      const bitmapNote = media.bitmapOnlySubtitles
        ? "Blu-ray PGS bitmap subs detected — running 0ms AI Look-Ahead (Parakeet)..."
        : "Pre-transcribing first 25s ahead of playback (Parakeet TDT 0.6B v2)...";
      subStatusLabel.textContent = bitmapNote;
      overlay.showReplayBanner(bitmapNote);

      const dur = media.info && media.info.duration ? media.info.duration : 60;
      const res = await api.startLookahead(
        media.filePath,
        dur,
        startAtSec || 0,
        timeline.audioTrackIndex
      );
      overlay.hideReplayBanner();

      if (!res || !res.ok) {
        setBadge("No Subtitles", "idle");
        subStatusLabel.textContent = (res && res.error) || "Look-ahead ASR unavailable";
        return;
      }

      applyCuesArray(
        res.cues,
        `0ms Look-Ahead (${res.completedChunks}/${res.totalChunks} chunks • ${String(res.provider || "cpu").toUpperCase()})`
      );
      const pct = Math.round((res.completedChunks / Math.max(1, res.totalChunks)) * 100);
      lookaheadBar.style.width = `${pct}%`;
      setBadge(pct >= 100 ? "0ms Ready (100%)" : `0ms Ahead (${pct}%)`, "ready");
    }

    async function handleOpenedMedia(media, opts) {
      if (!media || !media.ok) {
        if (media && media.error) {
          overlay.showReplayBanner(media.error);
          setTimeout(() => overlay.hideReplayBanner(), 4500);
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
      summaryShownForVideo = false;
      exportSrtBtn.disabled = true;
      lookaheadBar.style.width = "0%";
      resumeBanner.classList.add("ds-hidden");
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
      renderPlaylistUi();
      populateTracksAndChapters(media);

      dropZone.classList.add("ds-hidden");
      fileTitleLabel.textContent = media.fileName;
      timeline.loadMedia(media);

      const resumeSec = media.resume && media.resume.position > 3 ? media.resume.position : 0;

      if (media.isNetwork) {
        setBadge("Network Stream", "ready");
        subStatusLabel.textContent = "Streaming network URL (load .srt to enable immersion)";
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

    // IPC Listeners
    api.onLookaheadProgress((info) => {
      if (!info) return;
      if (info.status === "downloading" || info.status === "loading") {
        setBadge("Loading Model...", "working");
        overlay.showReplayBanner(info.message || "Preparing Parakeet TDT 0.6B v2...");
        subStatusLabel.textContent = info.message || "";
      } else if (info.status === "transcribing") {
        subStatusLabel.textContent = info.message || "";
      } else if (info.status === "done") {
        lookaheadBar.style.width = "100%";
        setBadge("0ms Ready (100%)", "ready");
        subStatusLabel.textContent = info.message || "0ms subtitles ready";
      } else if (info.status === "error") {
        overlay.showReplayBanner(info.message || "Look-ahead ASR error");
      }
    });

    api.onLookaheadCues((payload) => {
      if (!payload || !Array.isArray(payload.cues)) return;
      const pct = Math.round((payload.completedChunks / Math.max(1, payload.totalChunks)) * 100);
      lookaheadBar.style.width = `${pct}%`;
      setBadge(payload.isComplete ? "0ms Ready (100%)" : `0ms Ahead (${pct}%)`, "ready");
      applyCuesArray(
        payload.cues,
        payload.isComplete
          ? `0ms • ${payload.cues.length} lines ready & cached`
          : `0ms Look-Ahead: ${payload.cues.length} lines (${payload.completedChunks}/${payload.totalChunks} chunks)`
      );
    });

    api.onVocabUpdated((vocab) => {
      vocabTracker.setVocab(vocab || {});
      renderCurrentCue(true);
    });

    api.onSyncStatus((meta) => {
      const count = (meta && meta.wordCount) || Object.keys(vocabTracker.getVocab()).length;
      syncBtn.textContent = `✓ ${count}`;
      syncBtn.classList.add("dsp-synced");
      setTimeout(() => {
        syncBtn.textContent = "↻ Sync";
        syncBtn.classList.remove("dsp-synced");
      }, 2500);
    });

    // Video Events + Resume Persistence + Auto-Next Episode
    function updateTransport() {
      const t = timeline.currentTime;
      const d = timeline.duration;
      currentTimeLabel.textContent = formatTime(t);
      durationLabel.textContent = formatTime(d);
      if (!userScrubbing && d > 0) {
        seekBar.value = String(Math.round((t / d) * 1000));
      }
      playPauseBtn.textContent = timeline.paused ? "▶" : "⏸";

      // Update active chapter selector smoothly
      if (currentMedia && currentMedia.info && Array.isArray(currentMedia.info.chapters) && currentMedia.info.chapters.length > 0) {
        let activeCh = currentMedia.info.chapters[0];
        for (const ch of currentMedia.info.chapters) {
          if (ch.startTime <= t + 0.5) activeCh = ch;
        }
        if (activeCh && document.activeElement !== chapterSelect) {
          chapterSelect.value = String(activeCh.startTime);
        }
      }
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
    });
    videoEl.addEventListener("pause", () => {
      updateTransport();
      updateHistoryUi();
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

    // Multi-file Drag & Drop support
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

    // File, URL & Playlist Controls
    async function pickAndOpenVideos() {
      const res = await api.pickVideos();
      if (!res || !res.first) return;
      const customPlaylist =
        res.selectedPaths && res.selectedPaths.length > 1 ? res.selectedPaths : null;
      await handleOpenedMedia(res.first, { customPlaylist });
    }
    openVideoBtn.addEventListener("click", pickAndOpenVideos);
    dropOpenBtn.addEventListener("click", pickAndOpenVideos);

    function toggleUrlPanel() {
      eqPanel.classList.add("ds-hidden");
      eqToggleBtn.classList.remove("dsp-active");
      const opening = urlPanel.classList.contains("ds-hidden");
      urlPanel.classList.toggle("ds-hidden");
      openUrlBtn.classList.toggle("dsp-active", opening);
      if (opening) setTimeout(() => networkUrlInput.focus(), 20);
    }
    openUrlBtn.addEventListener("click", toggleUrlPanel);
    dropUrlBtn.addEventListener("click", toggleUrlPanel);
    closeUrlBtn.addEventListener("click", () => {
      urlPanel.classList.add("ds-hidden");
      openUrlBtn.classList.remove("dsp-active");
    });

    async function launchNetworkUrl() {
      const url = networkUrlInput.value.trim();
      if (!url) return;
      const media = await api.openNetworkStream(url);
      urlPanel.classList.add("ds-hidden");
      openUrlBtn.classList.remove("dsp-active");
      await handleOpenedMedia(media);
    }
    playUrlBtn.addEventListener("click", launchNetworkUrl);
    networkUrlInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") launchNetworkUrl();
    });

    playlistToggleBtn.addEventListener("click", () => {
      const hidden = playlistDrawer.classList.toggle("ds-hidden");
      playlistToggleBtn.classList.toggle("dsp-active", !hidden);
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

    // EQ & Aspect Ratio Controls
    eqToggleBtn.addEventListener("click", () => {
      urlPanel.classList.add("ds-hidden");
      openUrlBtn.classList.remove("dsp-active");
      const hidden = eqPanel.classList.toggle("ds-hidden");
      eqToggleBtn.classList.toggle("dsp-active", !hidden);
    });
    closeEqBtn.addEventListener("click", () => {
      eqPanel.classList.add("ds-hidden");
      eqToggleBtn.classList.remove("dsp-active");
    });

    eqPresetSelect.addEventListener("change", async () => {
      const preset = eqPresetSelect.value;
      const bands = EQ_PRESETS[preset] || EQ_PRESETS.flat;
      updateEqSlidersUi(bands);
      audioDsp.setAllBands(bands);
      settings = await api.saveSettings({ eqPreset: preset, eqBands: bands.slice() });
    });

    eqSliders.forEach((sl) => {
      sl.addEventListener("input", async () => {
        const idx = Number(sl.dataset.band);
        const db = Number(sl.value);
        const valEl = document.querySelector(`[data-band-val="${idx}"]`);
        if (valEl) valEl.textContent = `${db > 0 ? "+" : ""}${db}dB`;
        audioDsp.setBandGain(idx, db);
        const curBands = eqSliders.map((s) => Number(s.value));
        settings = await api.saveSettings({ eqPreset: "custom", eqBands: curBands });
      });
    });

    resetEqBtn.addEventListener("click", async () => {
      eqPresetSelect.value = "flat";
      const flat = [0, 0, 0, 0, 0];
      updateEqSlidersUi(flat);
      audioDsp.setAllBands(flat);
      applyAspectMode("fit");
      settings = await api.saveSettings({ eqPreset: "flat", eqBands: flat, aspectMode: "fit" });
    });

    aspectSelect.addEventListener("change", async () => {
      applyAspectMode(aspectSelect.value);
      settings = await api.saveSettings({ aspectMode: aspectSelect.value });
    });

    // Video Frame Snapshot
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
        overlay.showReplayBanner(`📷 Saved snapshot: ${res.filePath}`);
        setTimeout(() => overlay.hideReplayBanner(), 3000);
      }
    });

    // Multi-Track Audio, Subtitle & Chapter Selectors
    audioTrackSelect.addEventListener("change", () => {
      const idx = Number(audioTrackSelect.value) || 0;
      timeline.switchAudioTrack(idx);
      overlay.showReplayBanner(`Switched to Audio Track #${idx + 1}`);
      setTimeout(() => overlay.hideReplayBanner(), 2000);
    });

    subTrackSelect.addEventListener("change", async () => {
      const val = subTrackSelect.value;
      if (val === "off") {
        settings.enabled = false;
        overlay.clearCue();
        return;
      }
      settings.enabled = true;
      if (val === "ai") {
        await engageLookahead(currentMedia, timeline.currentTime);
        return;
      }
      if (val.startsWith("sub:") && currentMedia) {
        const idx = Number(val.slice(4));
        const res = await api.extractSubtitleTrack(currentMedia.filePath, idx);
        if (res && res.ok) {
          loadSubtitleText(res);
        } else {
          overlay.showReplayBanner((res && res.error) || "Switching to AI Look-Ahead...");
          setTimeout(() => overlay.hideReplayBanner(), 3500);
          subTrackSelect.value = "ai";
          await engageLookahead(currentMedia, timeline.currentTime);
        }
      }
    });

    chapterSelect.addEventListener("change", () => {
      const target = Number(chapterSelect.value) || 0;
      historyBrowseIdx = -1;
      timeline.currentTime = target;
      renderCurrentCue(true);
    });

    // Standard Controls
    loadSubBtn.addEventListener("click", async () => {
      const sub = await api.pickSubtitle();
      if (sub) loadSubtitleText(sub);
    });

    exportSrtBtn.addEventListener("click", async () => {
      if (!srtAdapter.cues || srtAdapter.cues.length === 0) return;
      const res = await api.exportSrt(srtAdapter.cues, currentMedia ? currentMedia.fileName : "subtitles");
      if (res && res.ok) {
        overlay.showReplayBanner(`Saved subtitles to ${res.filePath}`);
        setTimeout(() => overlay.hideReplayBanner(), 3000);
      }
    });

    immersionSlider.addEventListener("input", async () => {
      const pct = Number(immersionSlider.value);
      sliderReadout.textContent = `${pct}%`;
      settings.immersionPercent = pct;
      renderCurrentCue(true);
      await api.saveSettings({ immersionPercent: pct });
    });

    quizSelect.addEventListener("change", async () => {
      const mins = Number(quizSelect.value);
      settings.quizIntervalMinutes = mins;
      quizTimer.setIntervalMinutes(mins);
      await api.saveSettings({ quizIntervalMinutes: mins });
    });

    deviceSelect.addEventListener("change", async () => {
      settings = await api.saveSettings({ asrDevice: deviceSelect.value });
    });

    syncBtn.addEventListener("click", async () => {
      syncBtn.textContent = "Syncing...";
      const res = await api.syncNow();
      if (res && res.vocab) {
        vocabTracker.setVocab(res.vocab);
        renderCurrentCue(true);
      }
      const count = (res && res.wordCount) || Object.keys(vocabTracker.getVocab()).length;
      syncBtn.textContent = `✓ ${count}`;
      syncBtn.classList.add("dsp-synced");
      setTimeout(() => {
        syncBtn.textContent = "↻ Sync";
        syncBtn.classList.remove("dsp-synced");
      }, 2500);
    });

    summaryBtn.addEventListener("click", () => openSummary());

    playPauseBtn.addEventListener("click", () => {
      if (timeline.paused) timeline.play().catch(() => {});
      else timeline.pause();
    });
    videoEl.addEventListener("click", () => {
      if (timeline.paused) timeline.play().catch(() => {});
      else timeline.pause();
    });
    videoEl.addEventListener("dblclick", () => api.toggleFullscreen());

    back5Btn.addEventListener("click", () => {
      timeline.currentTime = Math.max(0, timeline.currentTime - 5);
      renderCurrentCue(true);
    });
    fwd5Btn.addEventListener("click", () => {
      timeline.currentTime = timeline.currentTime + 5;
      renderCurrentCue(true);
    });

    seekBar.addEventListener("input", () => {
      userScrubbing = true;
      const d = timeline.duration;
      if (d > 0) currentTimeLabel.textContent = formatTime((Number(seekBar.value) / 1000) * d);
    });
    seekBar.addEventListener("change", () => {
      userScrubbing = false;
      const d = timeline.duration;
      if (d > 0) {
        historyBrowseIdx = -1;
        timeline.currentTime = (Number(seekBar.value) / 1000) * d;
        renderCurrentCue(true);
      }
    });

    speedSelect.addEventListener("change", () => {
      timeline.playbackRate = Number(speedSelect.value) || 1.0;
    });

    volumeSlider.addEventListener("input", async () => {
      const val = Number(volumeSlider.value);
      updateVolumeUi(val);
      audioDsp.setVolume(val);
      await api.saveSettings({ volume: val });
    });

    offsetMinusBtn.addEventListener("click", () => {
      subtitleOffset = Math.round((subtitleOffset - 0.25) * 100) / 100;
      renderCurrentCue(true);
    });
    offsetPlusBtn.addEventListener("click", () => {
      subtitleOffset = Math.round((subtitleOffset + 0.25) * 100) / 100;
      renderCurrentCue(true);
    });
    fullscreenBtn.addEventListener("click", () => api.toggleFullscreen());

    // Caption History Arrows
    prevCueBtn.addEventListener("click", () => {
      const cues = srtAdapter.cues || [];
      if (cues.length === 0) return;
      const cur = historyBrowseIdx >= 0 ? historyBrowseIdx : findCueIndexAtTime(timeline.currentTime);
      historyBrowseIdx = Math.max(0, cur - 1);
      renderCueObject(cues[historyBrowseIdx], false);
      updateHistoryUi();
    });
    nextCueBtn.addEventListener("click", () => {
      const cues = srtAdapter.cues || [];
      if (historyBrowseIdx < 0) return;
      const liveIdx = findCueIndexAtTime(timeline.currentTime);
      if (historyBrowseIdx + 1 >= liveIdx && liveIdx >= 0) {
        historyBrowseIdx = -1;
        renderCurrentCue(true);
      } else if (historyBrowseIdx + 1 < cues.length) {
        historyBrowseIdx += 1;
        renderCueObject(cues[historyBrowseIdx], false);
        updateHistoryUi();
      } else {
        historyBrowseIdx = -1;
        renderCurrentCue(true);
      }
    });
    jumpCueBtn.addEventListener("click", () => {
      const cue = historyBrowseIdx >= 0 ? srtAdapter.cues[historyBrowseIdx] : null;
      if (!cue) return;
      historyBrowseIdx = -1;
      timeline.currentTime = Math.max(0, cue.startTime);
      renderCurrentCue(true);
    });
    backLiveBtn.addEventListener("click", () => {
      historyBrowseIdx = -1;
      renderCurrentCue(true);
    });

    // Keyboard shortcuts (Space, ←/→, Shift+←/→ Chapters, ↑/↓ Volume 200%, F Fullscreen)
    document.addEventListener("keydown", (e) => {
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT")) return;
      if (quizModal.isOpen || summaryModal.isOpen) return;

      if (e.code === "Space") {
        e.preventDefault();
        if (timeline.paused) timeline.play().catch(() => {});
        else timeline.pause();
      } else if (e.shiftKey && (e.code === "ArrowLeft" || e.code === "ArrowRight")) {
        const chapters = (currentMedia && currentMedia.info && currentMedia.info.chapters) || [];
        if (chapters.length > 0) {
          e.preventDefault();
          const t = timeline.currentTime;
          if (e.code === "ArrowRight") {
            const next = chapters.find((c) => c.startTime > t + 1);
            if (next) timeline.currentTime = next.startTime;
          } else {
            const prevs = chapters.filter((c) => c.startTime < t - 2);
            if (prevs.length > 0) timeline.currentTime = prevs[prevs.length - 1].startTime;
          }
          renderCurrentCue(true);
        }
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        timeline.currentTime = Math.max(0, timeline.currentTime - 5);
        renderCurrentCue(true);
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        timeline.currentTime = timeline.currentTime + 5;
        renderCurrentCue(true);
      } else if (e.code === "ArrowUp") {
        e.preventDefault();
        const nextVol = Math.min(2.0, Math.round((Number(volumeSlider.value) + 0.1) * 100) / 100);
        updateVolumeUi(nextVol);
        audioDsp.setVolume(nextVol);
      } else if (e.code === "ArrowDown") {
        e.preventDefault();
        const nextVol = Math.max(0, Math.round((Number(volumeSlider.value) - 0.1) * 100) / 100);
        updateVolumeUi(nextVol);
        audioDsp.setVolume(nextVol);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        api.toggleFullscreen();
      }
    });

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
      toggleEq: () => eqToggleBtn.click(),
      openUrlPanel: () => openUrlBtn.click(),
      setVolumeBoost: (v) => {
        updateVolumeUi(v);
        audioDsp.setVolume(v);
      },
      setEqPreset: (p) => {
        eqPresetSelect.value = p;
        eqPresetSelect.dispatchEvent(new Event("change"));
      },
      getState: () => ({
        currentTime: timeline.currentTime,
        duration: timeline.duration,
        paused: timeline.paused,
        cueCount: (srtAdapter.cues || []).length,
        badge: latencyBadge.textContent,
        audioTrackCount: audioTrackSelect.options.length,
        subTrackCount: subTrackSelect.options.length,
        chapterCount: chapterSelect.options.length,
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
