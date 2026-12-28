"use strict";

const path = require("path");
const { Worker } = require("worker_threads");
const localStore = require("../store/localStore");

const MODEL_DIR = path.join(localStore.STORE_DIR, "models", "zipformer-en-20M");

class StreamingAsrEngine {
  constructor(options) {
    const opts = options || {};
    this.onProgress = opts.onProgress || function () {};
    this.onTranscript = opts.onTranscript || function () {};
    this.onError = opts.onError || function () {};

    this._worker = null;
    this._ready = false;
    this._initPromise = null;
    this._lastFrameSentAt = 0;
  }

  isReady() {
    return this._ready;
  }

  async ensureStarted() {
    if (this._ready && this._worker) return { ok: true };
    if (this._initPromise) return this._initPromise;

    this._initPromise = new Promise((resolve) => {
      const workerPath = path.join(__dirname, "asrWorker.js");
      const worker = new Worker(workerPath, {
        workerData: { modelDir: MODEL_DIR },
      });
      this._worker = worker;

      let settled = false;
      const finish = (result) => {
        if (!settled) {
          settled = true;
          this._initPromise = null;
          resolve(result);
        }
      };

      worker.on("message", (msg) => {
        if (!msg) return;
        if (msg.type === "progress") {
          this.onProgress(msg);
        } else if (msg.type === "ready") {
          this._ready = true;
          finish({ ok: true });
        } else if (msg.type === "transcript") {
          this.onTranscript({ text: msg.text, isFinal: Boolean(msg.isFinal) });
        } else if (msg.type === "error") {
          this.onError(msg.error);
          if (!this._ready) {
            this.stop();
            finish({ ok: false, error: msg.error });
          }
        }
      });

      worker.on("error", (err) => {
        const message = err && err.message ? err.message : String(err);
        this.onError(message);
        this.stop();
        finish({ ok: false, error: message });
      });

      worker.on("exit", () => {
        this._ready = false;
        this._worker = null;
        if (!settled) {
          finish({ ok: false, error: "ASR worker exited unexpectedly" });
        }
      });

      worker.postMessage({ type: "init" });
    });

    return this._initPromise;
  }

  pushAudioFrame(pcmData) {
    if (!this._ready || !this._worker || !pcmData || pcmData.length === 0) return;

    // Rate guard: never flood worker faster than ~25 frames/sec
    const now = Date.now();
    if (now - this._lastFrameSentAt < 35) return;
    this._lastFrameSentAt = now;

    const float32 =
      pcmData instanceof Float32Array ? pcmData : new Float32Array(pcmData);
    // Transfer underlying ArrayBuffer (zero-copy!) so main process spends ~0ms
    const copy = new Float32Array(float32.length);
    copy.set(float32);
    this._worker.postMessage({ type: "audio", samples: copy }, [copy.buffer]);
  }

  reset() {
    if (this._worker && this._ready) {
      this._worker.postMessage({ type: "reset" });
    }
  }

  stop() {
    this._ready = false;
    this._initPromise = null;
    if (this._worker) {
      try {
        this._worker.terminate();
      } catch (_) {}
      this._worker = null;
    }
  }
}

module.exports = { StreamingAsrEngine, MODEL_DIR };
