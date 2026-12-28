"use strict";

const path = require("path");
const fs = require("fs");
const localStore = require("../store/localStore");

const DEFAULT_MODEL = "onnx-community/whisper-tiny.en";
const MODELS_DIR = path.join(localStore.STORE_DIR, "models");

// Common Whisper hallucinations on quiet/music-only chunks
const HALLUCINATION_PATTERNS = [
  /^\[.*\]$/,
  /^\(.*\)$/,
  /^thank you\.?$/i,
  /^thanks for watching\.?$/i,
  /^subtitles by/i,
  /^you\.?$/i,
  /^\.+$/,
];

function cleanTranscriptText(raw) {
  const text = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || text.length < 2) return "";
  for (const re of HALLUCINATION_PATTERNS) {
    if (re.test(text)) return "";
  }
  return text;
}

class WhisperEngine {
  constructor(options) {
    const opts = options || {};
    this.modelId = opts.modelId || DEFAULT_MODEL;
    this.onProgress = opts.onProgress || function () {};
    this._transcriber = null;
    this._loadingPromise = null;
    this._busy = false;
  }

  isReady() {
    return Boolean(this._transcriber);
  }

  async ensureLoaded() {
    if (this._transcriber) return this._transcriber;
    if (this._loadingPromise) return this._loadingPromise;

    this._loadingPromise = (async () => {
      if (!fs.existsSync(MODELS_DIR)) {
        fs.mkdirSync(MODELS_DIR, { recursive: true });
      }

      let transformers;
      try {
        transformers = await import("@huggingface/transformers");
      } catch (err) {
        throw new Error(
          'Local Whisper requires "@huggingface/transformers". Run "npm install" inside desktop/ and restart.'
        );
      }

      if (transformers.env) {
        transformers.env.cacheDir = MODELS_DIR;
        transformers.env.allowLocalModels = true;
      }

      this.onProgress({
        status: "loading",
        message: `Loading local Whisper model (${this.modelId})...`,
        progress: 0,
      });

      const transcriber = await transformers.pipeline(
        "automatic-speech-recognition",
        this.modelId,
        {
          dtype: {
            encoder_model: "q8",
            decoder_model_merged: "q4",
          },
          device: "cpu",
          progress_callback: (info) => {
            if (!info) return;
            const pct =
              typeof info.progress === "number" ? Math.round(info.progress) : null;
            this.onProgress({
              status: info.status || "progress",
              file: info.file || "",
              progress: pct,
              message:
                pct !== null
                  ? `Downloading Whisper model (${pct}%)...`
                  : `Preparing Whisper (${info.status || "loading"})...`,
            });
          },
        }
      );

      this._transcriber = transcriber;
      this.onProgress({ status: "ready", message: "Live Audio Whisper ready", progress: 100 });
      return transcriber;
    })();

    try {
      return await this._loadingPromise;
    } catch (err) {
      this._loadingPromise = null;
      throw err;
    }
  }

  /**
   * Transcribe a 16kHz mono Float32 PCM audio chunk.
   * Drops overlapping requests if inference is already busy so live captions never lag behind.
   */
  async transcribePcm16k(pcmData) {
    if (!pcmData || pcmData.length < 1600) {
      return { ok: true, text: "", skipped: true };
    }
    if (this._busy) {
      return { ok: true, text: "", dropped: true };
    }

    this._busy = true;
    try {
      const transcriber = await this.ensureLoaded();
      const audio =
        pcmData instanceof Float32Array ? pcmData : new Float32Array(pcmData);

      const output = await transcriber(audio, {
        sampling_rate: 16000,
        chunk_length_s: 10,
        return_timestamps: false,
        num_beams: 1,
        do_sample: false,
        max_new_tokens: 48,
      });

      const rawText = output && typeof output.text === "string" ? output.text : "";
      const text = cleanTranscriptText(rawText);
      return { ok: true, text };
    } catch (err) {
      return {
        ok: false,
        text: "",
        error: err && err.message ? err.message : String(err),
      };
    } finally {
      this._busy = false;
    }
  }
}

module.exports = { WhisperEngine, cleanTranscriptText, DEFAULT_MODEL, MODELS_DIR };
