"use strict";

const path = require("path");
const { Worker } = require("worker_threads");
const localStore = require("../store/localStore");

const MODEL_DIR = path.join(localStore.STORE_DIR, "models", "moonshine-base-en-int8");

function toFloat32Array(data) {
  if (!data) return null;
  if (data instanceof Float32Array) return data;
  if (ArrayBuffer.isView(data)) {
    // Copy to an aligned buffer first so odd byteOffsets never throw RangeError
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const aligned = new ArrayBuffer(Math.floor(bytes.byteLength / 4) * 4);
    new Uint8Array(aligned).set(bytes.subarray(0, aligned.byteLength));
    return new Float32Array(aligned);
  }
  if (data instanceof ArrayBuffer) {
    return new Float32Array(data);
  }
  if (Array.isArray(data) || typeof data.length === "number") {
    return Float32Array.from(data);
  }
  return null;
}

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
          this.onTranscript({
            text: msg.text,
            isFinal: Boolean(msg.isFinal),
            utteranceId: msg.utteranceId || 0,
          });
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

  pushAudioFrame(pcmData, sampleRate) {
    if (!this._ready || !this._worker || !pcmData) return;

    const rate = Number(sampleRate) > 0 ? Number(sampleRate) : 16000;
    const float32 = toFloat32Array(pcmData);
    if (!float32 || float32.length === 0) return;

    // Transfer underlying ArrayBuffer (zero-copy) so main process spends ~0ms
    const copy = new Float32Array(float32.length);
    copy.set(float32);
    this._worker.postMessage(
      { type: "audio", samples: copy, sampleRate: rate, sentAt: Date.now() },
      [copy.buffer]
    );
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
