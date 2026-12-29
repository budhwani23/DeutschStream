(function () {
  "use strict";

  const DS = window.DeutschStream || {};
  const api = window.dsPlayer;

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => (n < 10 ? `0${n}` : String(n));
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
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
   * Thin facade over <video> that handles both native MP4/WebM seeking AND
   * virtual offset seeking when playing an on-the-fly ffmpeg-remuxed MKV stream!
   */
  class MediaTimelineController {
    constructor(videoEl) {
      this.video = videoEl;
      this.needsRemux = false;
      this.remuxBaseUrl = "";
      this.remuxOffsetSec = 0;
      this.knownDuration = 0;
    }

    loadMedia(media) {
      this.needsRemux = Boolean(media.needsRemux);
      this.remuxBaseUrl = media.remuxBaseUrl || "";
      this.remuxOffsetSec = 0;
      this.knownDuration = Number(media.info && media.info.duration) || 0;
      this.video.src = media.streamUrl;
      this.video.load();
    }

    get currentTime() {
      const t = Number(this.video.currentTime) || 0;
      return this.needsRemux ? this.remuxOffsetSec + t : t;
    }

    set currentTime(sec) {
      const target = Math.max(0, Math.min(this.duration || 1e9, Number(sec) || 0));
      if (this.needsRemux && this.remuxBaseUrl) {
        const wasPaused = this.video.paused;
        const rate = this.video.playbackRate || 1.0;
        this.remuxOffsetSec = target;
        this.video.src = `${this.remuxBaseUrl}?start=${target.toFixed(2)}`;
        this.video.load();
        this.video.playbackRate = rate;
        if (!wasPaused) {
          this.video.play().catch(() => {});
        }
      } else {
        this.video.currentTime = target;
      }
      api.notifySeek(target);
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
    };

    const videoEl = document.getElementById("videoEl");
    const timeline = new MediaTimelineController(videoEl);
    const overlay = new PlayerOverlayAdapter();
    const srtAdapter = new DS.SrtVttAdapter();
    const replacer = new DS.ReplacerEngine(initData.dictionary || {}, initData.lemmaMap || {});
    const vocabTracker = new DS.VocabTracker(desktopStorageAdapter);
    vocabTracker.setVocab(initData.vocab || {});

    const stage = document.getElementById("stage");
    const dropZone = document.getElementById("dropZone");
    const dropOpenBtn = document.getElementById("dropOpenBtn");
    const openVideoBtn = document.getElementById("openVideoBtn");
    const loadSubBtn = document.getElementById("loadSubBtn");
    const exportSrtBtn = document.getElementById("exportSrtBtn");
    const latencyBadge = document.getElementById("latencyBadge");
    const immersionSlider = document.getElementById("immersionSlider");
    const sliderReadout = document.getElementById("sliderReadout");
    const quizSelect = document.getElementById("quizSelect");
    const deviceSelect = document.getElementById("deviceSelect");
    const syncBtn = document.getElementById("syncBtn");
    const summaryBtn = document.getElementById("summaryBtn");

    const seekBar = document.getElementById("seekBar");
    const lookaheadBar = document.getElementById("lookaheadBar");
    const currentTimeLabel = document.getElementById("currentTimeLabel");
    const durationLabel = document.getElementById("durationLabel");
    const playPauseBtn = document.getElementById("playPauseBtn");
    const back5Btn = document.getElementById("back5Btn");
    const fwd5Btn = document.getElementById("fwd5Btn");
    const speedSelect = document.getElementById("speedSelect");
    const volumeSlider = document.getElementById("volumeSlider");
    const fileTitleLabel = document.getElementById("fileTitleLabel");
    const subStatusLabel = document.getElementById("subStatusLabel");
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
    const sessionWords = new Map();

    // Caption history for stepping back with ◀ / ▶ and jumping video to earlier lines
    let historyBrowseIdx = -1; // -1 = live synced to video.currentTime

    function setBadge(text, state) {
      latencyBadge.textContent = text;
      latencyBadge.className = `dsp-badge dsp-badge-${state || "idle"}`;
    }

    function hydrateControls() {
      const pct = Math.min(100, Math.max(1, Number(settings.immersionPercent) || 20));
      immersionSlider.value = String(pct);
      sliderReadout.textContent = `${pct}%`;
      quizSelect.value = String(settings.quizIntervalMinutes ?? 5);
      deviceSelect.value = settings.asrDevice || "cpu";
      if (settings.volume !== undefined) {
        videoEl.volume = Math.min(1, Math.max(0, Number(settings.volume)));
        volumeSlider.value = String(videoEl.volume);
      }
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
        // Keep last subtitle visible when paused or hovering so user can inspect meanings!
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
      const tag = labelMap[subPayload.source] || `0ms • ${cues.length} lines`;
      setBadge("0ms Locked", "ready");
      subStatusLabel.textContent = tag;
      renderCurrentCue(true);
    }

    async function handleOpenedMedia(media) {
      if (!media || !media.ok) {
        if (media && media.error) {
          overlay.showReplayBanner(media.error);
          setTimeout(() => overlay.hideReplayBanner(), 4500);
        }
        return;
      }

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
      overlay.clearCue();

      dropZone.classList.add("ds-hidden");
      fileTitleLabel.textContent = media.fileName;
      timeline.loadMedia(media);

      if (media.subtitle && media.subtitle.content) {
        loadSubtitleText(media.subtitle);
        timeline.play().catch(() => {});
        return;
      }

      // No existing subtitles -> engage Look-Ahead Pre-Transcriber so playback begins with 0ms subtitles!
      setBadge("Pre-Transcribing...", "working");
      subStatusLabel.textContent = "Pre-transcribing first 25s ahead of playback (Parakeet TDT 0.6B v2)...";
      overlay.showReplayBanner("Zero-Latency Mode: Pre-transcribing opening scene before playback...");

      const dur = media.info && media.info.duration ? media.info.duration : 60;
      const res = await api.startLookahead(media.filePath, dur, 0);
      overlay.hideReplayBanner();

      if (!res || !res.ok) {
        setBadge("No Subtitles", "idle");
        subStatusLabel.textContent = (res && res.error) || "Look-ahead ASR unavailable";
        timeline.play().catch(() => {});
        return;
      }

      applyCuesArray(
        res.cues,
        `0ms Look-Ahead (${res.completedChunks}/${res.totalChunks} chunks • ${String(res.provider || "cpu").toUpperCase()})`
      );
      const pct = Math.round((res.completedChunks / Math.max(1, res.totalChunks)) * 100);
      lookaheadBar.style.width = `${pct}%`;
      setBadge(pct >= 100 ? "0ms Ready (100%)" : `0ms Ahead (${pct}%)`, "ready");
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

    api.onOpenInitialVideo(async (filePath) => {
      const media = await api.openVideoPath(filePath);
      await handleOpenedMedia(media);
    });

    // Video Events
    function updateTransport() {
      const t = timeline.currentTime;
      const d = timeline.duration;
      currentTimeLabel.textContent = formatTime(t);
      durationLabel.textContent = formatTime(d);
      if (!userScrubbing && d > 0) {
        seekBar.value = String(Math.round((t / d) * 1000));
      }
      playPauseBtn.textContent = timeline.paused ? "▶" : "⏸";
    }

    videoEl.addEventListener("timeupdate", () => {
      updateTransport();
      renderCurrentCue(false);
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
    });
    videoEl.addEventListener("ended", () => {
      updateTransport();
      if (!summaryShownForVideo && sessionWords.size > 0) {
        summaryShownForVideo = true;
        openSummary();
      }
    });

    // Drag & Drop support
    stage.addEventListener("dragover", (e) => {
      e.preventDefault();
      stage.classList.add("dsp-dragover");
    });
    stage.addEventListener("dragleave", () => stage.classList.remove("dsp-dragover"));
    stage.addEventListener("drop", async (e) => {
      e.preventDefault();
      stage.classList.remove("dsp-dragover");
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || files.length === 0) return;
      const filePath = api.getPathForFile(files[0]);
      if (!filePath) return;
      if (/\.(srt|vtt)$/i.test(filePath)) {
        const sub = await api.pickSubtitle();
        if (sub) loadSubtitleText(sub);
      } else {
        const media = await api.openVideoPath(filePath);
        await handleOpenedMedia(media);
      }
    });

    // Controls
    async function pickAndOpenVideo() {
      const media = await api.pickVideo();
      if (media) await handleOpenedMedia(media);
    }
    openVideoBtn.addEventListener("click", pickAndOpenVideo);
    dropOpenBtn.addEventListener("click", pickAndOpenVideo);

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
      if (d > 0) {
        currentTimeLabel.textContent = formatTime((Number(seekBar.value) / 1000) * d);
      }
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
      videoEl.volume = Number(volumeSlider.value);
      await api.saveSettings({ volume: videoEl.volume });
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

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT")) return;
      if (quizModal.isOpen || summaryModal.isOpen) return;
      if (e.code === "Space") {
        e.preventDefault();
        if (timeline.paused) timeline.play().catch(() => {});
        else timeline.pause();
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        timeline.currentTime = Math.max(0, timeline.currentTime - 5);
        renderCurrentCue(true);
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        timeline.currentTime = timeline.currentTime + 5;
        renderCurrentCue(true);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        api.toggleFullscreen();
      }
    });

    // Expose clean test hooks on window for automated headless screenshot verification
    window.__dsPlayerDebug = {
      timeline,
      srtAdapter,
      replacer,
      quizModal,
      summaryModal,
      openSummary,
      renderCurrentCue,
      openVideo: async (filePath) => {
        const media = await api.openVideoPath(filePath);
        await handleOpenedMedia(media);
        return media;
      },
      openSampleQuiz: () => {
        const recent = replacer.getRecentShownWords();
        if (recent.length > 0) {
          quizModal.open(recent[0]);
          return true;
        }
        return false;
      },
      stepPrevCue: () => prevCueBtn.click(),
      getState: () => ({
        currentTime: timeline.currentTime,
        duration: timeline.duration,
        paused: timeline.paused,
        cueCount: (srtAdapter.cues || []).length,
        badge: latencyBadge.textContent,
        subtitleText: overlay.subtitleBox.textContent,
        sessionWordCount: sessionWords.size,
      }),
    };

    if (initData.initialVideoPath) {
      const media = await api.openVideoPath(initData.initialVideoPath);
      await handleOpenedMedia(media);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
