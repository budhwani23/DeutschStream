"use strict";

const fs = require("fs");
const path = require("path");
const { Worker } = require("worker_threads");
const localStore = require("../store/localStore");
const { extractAudioChunkPcm16k } = require("./ffmpegUtil");
const { saveCachedSrt } = require("./subtitleCache");

const MODELS_ROOT = path.join(localStore.STORE_DIR, "models");
const CHUNK_SECONDS = 25;

/**
 * Look-Ahead Pre-Transcriber for True 0ms Subtitle Latency.
 *
 * Reads 25s audio chunks directly from the video file AHEAD of playback using `ffmpeg-static`,
 * runs Silero VAD + NVIDIA Parakeet TDT 0.6B v2 in a background worker thread, emits exact
 * timestamped cues { startTime, endTime, text } BEFORE the actor speaks, supports instant
 * seek preemption, and caches completed transcripts permanently as .srt!
 */
class LookaheadTranscriber {
  constructor(options) {
    const opts = options || {};
    this.onProgress = opts.onProgress || function () {};
    this.onCues = opts.onCues || function () {};
    this.onError = opts.onError || function () {};
    this.modelsRoot = opts.modelsRoot || MODELS_ROOT;
    this.chunkSeconds = Number(opts.chunkSeconds) || CHUNK_SECONDS;

    this._worker = null;
    this._ready = false;
    this._initPromise = null;
    this._activeDevice = "cpu";
    this._activeSourceLang = "en";
    this._activeModelName = "Parakeet TDT 0.6B v2";

    this._jobId = 0;
    this._running = false;
    this._filePath = "";
    this._duration = 0;
    this._totalChunks = 0;
    this._priorityChunk = 0;
    this._completedChunks = new Set();
    this._cuesByChunk = new Map();
    this._abortCtrl = null;
    this._pendingResolve = null;
  }

  async ensureWorker(device, sourceLang) {
    const targetDevice = device || "cpu";
    const targetLang = String(sourceLang || "en").toLowerCase();
    if (
      this._ready &&
      this._worker &&
      this._activeDevice === targetDevice &&
      this._activeSourceLang === targetLang
    ) {
      return { ok: true, provider: this._activeDevice, modelName: this._activeModelName, sourceLang: targetLang };
    }
    if (this._worker && (this._activeDevice !== targetDevice || this._activeSourceLang !== targetLang)) {
      this._terminateWorker();
    }
    if (this._initPromise) return this._initPromise;

    this._initPromise = new Promise((resolve) => {
      let workerPath = path.join(__dirname, "lookaheadWorker.js");
      if (workerPath.includes("app.asar") && !workerPath.includes("app.asar.unpacked")) {
        const unpacked = workerPath.replace("app.asar", "app.asar.unpacked");
        if (fs.existsSync(unpacked)) workerPath = unpacked;
      }
      const worker = new Worker(workerPath, {
        workerData: { modelsRoot: this.modelsRoot },
      });
      this._worker = worker;

      let settled = false;
      const finish = (res) => {
        if (!settled) {
          settled = true;
          this._initPromise = null;
          resolve(res);
        }
      };

      worker.on("message", (msg) => {
        if (!msg) return;
        if (msg.type === "progress") {
          this.onProgress(msg);
        } else if (msg.type === "ready") {
          this._ready = true;
          this._activeDevice = msg.provider || "cpu";
          this._activeSourceLang = msg.sourceLang || targetLang;
          this._activeModelName = msg.modelName || "Parakeet TDT 0.6B v2";
          finish({
            ok: true,
            provider: this._activeDevice,
            modelName: this._activeModelName,
            sourceLang: this._activeSourceLang,
          });
        } else if (msg.type === "chunk-result") {
          if (this._pendingResolve) {
            const fn = this._pendingResolve;
            this._pendingResolve = null;
            fn(msg);
          }
        } else if (msg.type === "error") {
          this.onError(msg.error);
          if (this._pendingResolve) {
            const fn = this._pendingResolve;
            this._pendingResolve = null;
            fn({ error: msg.error, cues: [] });
          }
          if (!this._ready) {
            this._terminateWorker();
            finish({ ok: false, error: msg.error });
          }
        }
      });

      worker.on("error", (err) => {
        const message = err && err.message ? err.message : String(err);
        this.onError(message);
        if (this._pendingResolve) {
          const fn = this._pendingResolve;
          this._pendingResolve = null;
          fn({ error: message, cues: [] });
        }
        this._terminateWorker();
        finish({ ok: false, error: message });
      });

      worker.on("exit", () => {
        this._ready = false;
        this._worker = null;
        if (this._pendingResolve) {
          const fn = this._pendingResolve;
          this._pendingResolve = null;
          fn({ error: "Worker exited", cues: [] });
        }
        if (!settled) {
          finish({ ok: false, error: "Lookahead ASR worker exited unexpectedly" });
        }
      });

      worker.postMessage({ type: "init", config: { device: targetDevice, sourceLang: targetLang } });
    });

    return this._initPromise;
  }

  _mergeAllCues() {
    const merged = [];
    const keys = Array.from(this._cuesByChunk.keys()).sort((a, b) => a - b);
    for (const k of keys) {
      const list = this._cuesByChunk.get(k) || [];
      for (const c of list) merged.push(c);
    }
    merged.sort((a, b) => a.startTime - b.startTime);
    return merged;
  }

  _pickNextChunkIndex() {
    // 1. Scan forward from current playback/seek position first (look-ahead!)
    for (let i = this._priorityChunk; i < this._totalChunks; i++) {
      if (!this._completedChunks.has(i)) return i;
    }
    // 2. Backfill any earlier un-transcribed chunks once ahead-of-playhead is complete
    for (let i = 0; i < this._priorityChunk; i++) {
      if (!this._completedChunks.has(i)) return i;
    }
    return -1;
  }

  /**
   * Starts look-ahead pre-transcription for a video file.
   * Resolves as soon as the initial chunk at `startAtSec` is ready (so playback begins at 0ms!),
   * while remaining chunks continue seamlessly in the background.
   */
  async startForFile(filePath, durationSec, options) {
    const opts = options || {};
    this.cancelJob();

    const jobId = ++this._jobId;
    this._filePath = filePath;
    this._audioTrackIndex = Math.max(0, Number(opts.audioTrackIndex) || 0);
    this._sourceLang = String(opts.sourceLang || "en").toLowerCase();
    this._duration = Math.max(1, Number(durationSec) || this.chunkSeconds);
    this._totalChunks = Math.max(1, Math.ceil(this._duration / this.chunkSeconds));
    this._priorityChunk = Math.min(
      this._totalChunks - 1,
      Math.max(0, Math.floor((Number(opts.startAtSec) || 0) / this.chunkSeconds))
    );
    this._completedChunks.clear();
    this._cuesByChunk.clear();
    this._running = true;

    const init = await this.ensureWorker(opts.device || "cpu", this._sourceLang);
    if (!init || !init.ok || jobId !== this._jobId) {
      this._running = false;
      return { ok: false, error: (init && init.error) || "Worker init failed" };
    }

    // Run first chunk synchronously so caller knows the first 25s are ready at 0ms!
    const firstIdx = this._pickNextChunkIndex();
    if (firstIdx >= 0) {
      await this._processSingleChunk(jobId, firstIdx);
    }

    // Continue remaining chunks in background without blocking playback
    this._pumpRemaining(jobId);

    return {
      ok: true,
      provider: this._activeDevice,
      modelName: this._activeModelName,
      sourceLang: this._activeSourceLang,
      cues: this._mergeAllCues(),
      completedChunks: this._completedChunks.size,
      totalChunks: this._totalChunks,
    };
  }

  notifySeek(seconds) {
    if (!this._running || this._totalChunks <= 1) return;
    const idx = Math.min(
      this._totalChunks - 1,
      Math.max(0, Math.floor(Math.max(0, Number(seconds) || 0) / this.chunkSeconds))
    );
    this._priorityChunk = idx;
    // Abort any in-flight ffmpeg extraction for a far-away chunk so the sought chunk jumps the queue
    if (!this._completedChunks.has(idx) && this._abortCtrl) {
      try {
        this._abortCtrl.abort();
      } catch (_) {}
    }
  }

  async _processSingleChunk(jobId, chunkIndex) {
    if (!this._running || jobId !== this._jobId || !this._worker) return false;

    const chunkStartSec = chunkIndex * this.chunkSeconds;
    const remaining = Math.max(0.5, this._duration - chunkStartSec);
    const chunkDur = Math.min(this.chunkSeconds, remaining);

    this.onProgress({
      status: "transcribing",
      chunkIndex,
      completedChunks: this._completedChunks.size,
      totalChunks: this._totalChunks,
      progress: Math.round((this._completedChunks.size / this._totalChunks) * 100),
      message: `Pre-transcribing ${Math.floor(chunkStartSec)}s–${Math.floor(chunkStartSec + chunkDur)}s (${this._completedChunks.size}/${this._totalChunks})...`,
    });

    this._abortCtrl = new AbortController();
    let samples;
    try {
      samples = await extractAudioChunkPcm16k(
        this._filePath,
        chunkStartSec,
        chunkDur,
        this._abortCtrl.signal,
        this._audioTrackIndex
      );
    } catch (err) {
      this._abortCtrl = null;
      this.onError(`Audio extract failed at ${chunkStartSec}s: ${err.message}`);
      this._completedChunks.add(chunkIndex);
      return false;
    }
    this._abortCtrl = null;

    if (!this._running || jobId !== this._jobId || !this._worker) return false;
    if (!samples || samples.length === 0) {
      // Aborted due to seek -> don't mark completed; let loop re-pick priority chunk
      if (this._priorityChunk !== chunkIndex && !this._completedChunks.has(this._priorityChunk)) {
        return false;
      }
      this._completedChunks.add(chunkIndex);
      return true;
    }

    const res = await new Promise((resolve) => {
      this._pendingResolve = resolve;
      const copy = new Float32Array(samples.length);
      copy.set(samples);
      this._worker.postMessage(
        {
          type: "transcribe-chunk",
          jobId,
          chunkIndex,
          chunkStartSec,
          samples: copy,
        },
        [copy.buffer]
      );
    });

    if (!this._running || jobId !== this._jobId) return false;

    this._completedChunks.add(chunkIndex);
    if (res && Array.isArray(res.cues)) {
      this._cuesByChunk.set(chunkIndex, res.cues);
    }

    const merged = this._mergeAllCues();
    const isComplete = this._completedChunks.size >= this._totalChunks;
    if (isComplete && merged.length > 0) {
      saveCachedSrt(this._filePath, merged, this._sourceLang);
    }

    this.onCues({
      cues: merged,
      completedChunks: this._completedChunks.size,
      totalChunks: this._totalChunks,
      isComplete,
      chunkStartSec,
      chunkEndSec: chunkStartSec + chunkDur,
      decodeMs: (res && res.decodeMs) || 0,
    });

    if (isComplete) {
      this.onProgress({
        status: "done",
        completedChunks: this._totalChunks,
        totalChunks: this._totalChunks,
        progress: 100,
        message: `0ms subtitles ready (${merged.length} lines cached)`,
      });
    }

    return true;
  }

  async _pumpRemaining(jobId) {
    while (this._running && jobId === this._jobId) {
      const nextIdx = this._pickNextChunkIndex();
      if (nextIdx < 0) {
        this._running = false;
        break;
      }
      await this._processSingleChunk(jobId, nextIdx);
    }
  }

  getAllCues() {
    return this._mergeAllCues();
  }

  cancelJob() {
    this._jobId++;
    this._running = false;
    if (this._abortCtrl) {
      try {
        this._abortCtrl.abort();
      } catch (_) {}
      this._abortCtrl = null;
    }
  }

  _terminateWorker() {
    this._ready = false;
    this._initPromise = null;
    if (this._worker) {
      try {
        this._worker.terminate();
      } catch (_) {}
      this._worker = null;
    }
  }

  stop() {
    this.cancelJob();
    this._terminateWorker();
  }
}

module.exports = { LookaheadTranscriber, CHUNK_SECONDS };
