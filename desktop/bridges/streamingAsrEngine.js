"use strict";

const path = require("path");
const { Worker } = require("worker_threads");
const localStore = require("../store/localStore");

const MODELS_ROOT = path.join(localStore.STORE_DIR, "models");
const MODEL_DIR = path.join(MODELS_ROOT, "parakeet-tdt-0.6b-v2-int8");

class StreamingAsrEngine {
  constructor(options) {
    const opts = options || {};
    this.onProgress = opts.onProgress || function () {};
    this.onTranscript = opts.onTranscript || function () {};
    this.onError = opts.onError || function () {};

    this._worker = null;
    this._ready = false;
    this._initPromise = null;
    this._activeConfig = null;
    this._activeProvider = "cpu";
  }

  isReady() {
    return this._ready;
  }

  getActiveProvider() {
    return this._activeProvider;
  }

  async _spawnAndInit(nextConfig) {
    return new Promise((resolve) => {
      const workerPath = path.join(__dirname, "asrWorker.js");
      const worker = new Worker(workerPath, {
        workerData: { modelsRoot: MODELS_ROOT },
      });
      this._worker = worker;

      let settled = false;
      const finish = (result) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      worker.on("message", (msg) => {
        if (!msg) return;
        if (msg.type === "progress") {
          this.onProgress(msg);
        } else if (msg.type === "ready") {
          this._ready = true;
          this._activeProvider = msg.provider || "cpu";
          finish({
            ok: true,
            provider: this._activeProvider,
            mode: msg.mode || nextConfig.asrMode,
            note: msg.note || "",
          });
        } else if (msg.type === "transcript") {
          this.onTranscript({
            text: msg.text,
            isFinal: Boolean(msg.isFinal),
            pass: msg.pass || "final",
            decodeMs: msg.decodeMs || 0,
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

      worker.on("exit", (code) => {
        this._ready = false;
        this._worker = null;
        if (!settled) {
          finish({ ok: false, error: `ASR worker exited unexpectedly (code ${code})`, crashed: true });
        }
      });

      worker.postMessage({ type: "init", config: nextConfig });
    });
  }

  async ensureStarted(config) {
    const nextConfig = {
      asrMode: (config && config.asrMode) || "parakeet",
      asrDevice: (config && config.asrDevice) || "auto",
      beamWidth: Number(config && config.beamWidth) || 8,
      hotwords: (config && config.hotwords) || "",
      enablePunctuation: config && config.enablePunctuation !== undefined ? Boolean(config.enablePunctuation) : true,
    };

    const configChanged =
      this._activeConfig &&
      JSON.stringify(this._activeConfig) !== JSON.stringify(nextConfig);

    if (configChanged) {
      this.stop();
    }

    if (this._ready && this._worker) {
      return { ok: true, provider: this._activeProvider, mode: nextConfig.asrMode };
    }
    if (this._initPromise) return this._initPromise;

    this._activeConfig = nextConfig;
    this._initPromise = (async () => {
      try {
        const firstRes = await this._spawnAndInit(nextConfig);
        if (firstRes && firstRes.ok) return firstRes;

        // If GPU/Auto crashed natively (e.g. missing CUDA/cuDNN DLLs on Windows),
        // retry automatically on CPU so Live Audio never silently fails!
        if (nextConfig.asrDevice !== "cpu") {
          this.stop();
          const cpuCfg = { ...nextConfig, asrDevice: "cpu" };
          this._activeConfig = cpuCfg;
          const fallbackRes = await this._spawnAndInit(cpuCfg);
          if (fallbackRes && fallbackRes.ok) {
            return {
              ...fallbackRes,
              note:
                fallbackRes.note ||
                "GPU init failed (check CUDA 12 / cuDNN 9) — auto-switched to CPU mode!",
            };
          }
        }
        return firstRes;
      } finally {
        this._initPromise = null;
      }
    })();

    return this._initPromise;
  }

  pushAudioFrame(pcmData, sampleRate) {
    if (!this._ready || !this._worker || !pcmData || pcmData.length === 0) return;

    const rate = Number(sampleRate) > 0 ? Number(sampleRate) : 16000;
    const float32 = pcmData instanceof Float32Array ? pcmData : new Float32Array(pcmData);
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

module.exports = { StreamingAsrEngine, MODEL_DIR, MODELS_ROOT };
