"use strict";

const TARGET_RATE = 16000;

function resampleFloat32(samples, srcRate, dstRate) {
  if (srcRate === dstRate) return samples;
  const ratio = srcRate / dstRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  if (Math.abs(ratio - Math.round(ratio)) < 0.001) {
    const step = Math.round(ratio);
    const inv = 1 / step;
    for (let i = 0; i < outLen; i++) {
      let acc = 0;
      const base = i * step;
      for (let k = 0; k < step; k++) acc += samples[base + k];
      out[i] = acc * inv;
    }
    return out;
  }
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return out;
}

function float32ToPcm16Buffer(float32) {
  const buf = Buffer.allocUnsafe(float32.length * 2);
  for (let i = 0; i < float32.length; i++) {
    const clamped = Math.max(-1, Math.min(1, float32[i]));
    const s = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    buf.writeInt16LE(s, i * 2);
  }
  return buf;
}

/**
 * Optional Cloud Streaming ASR Engine (Deepgram Nova-3 / Nova-2 BYOK).
 * Streams 16kHz linear16 PCM over WebSocket for ~200ms latency, near-human accuracy,
 * and ~0% local CPU/GPU usage.
 */
class DeepgramAsrEngine {
  constructor(options) {
    const opts = options || {};
    this.onProgress = opts.onProgress || function () {};
    this.onTranscript = opts.onTranscript || function () {};
    this.onError = opts.onError || function () {};
    this._WebSocketCtor = opts.WebSocketCtor || globalThis.WebSocket;

    this._ws = null;
    this._ready = false;
    this._keepAliveTimer = null;
    this._lastText = "";
  }

  isReady() {
    return this._ready;
  }

  async ensureStarted(config) {
    const cfg = config || {};
    const apiKey = String(cfg.deepgramApiKey || "").trim();
    if (!apiKey) {
      const msg = "Deepgram API key required. Add your key in Settings (⚙) -> Live Audio.";
      this.onError(msg);
      return { ok: false, error: msg };
    }

    if (!this._WebSocketCtor) {
      const msg = "WebSocket client unavailable in this runtime.";
      this.onError(msg);
      return { ok: false, error: msg };
    }

    this.stop();

    const model = String(cfg.deepgramModel || "nova-3").trim() || "nova-3";
    const baseUrl = String(cfg.wsBaseUrl || "wss://api.deepgram.com/v1/listen");
    const params = new URLSearchParams({
      model,
      language: "en",
      smart_format: "true",
      punctuate: "true",
      interim_results: "true",
      endpointing: "350",
      encoding: "linear16",
      sample_rate: String(TARGET_RATE),
      channels: "1",
    });

    // Optional hotwords/keyterms boost
    const hotwords = String(cfg.hotwords || "")
      .split(/[\r\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 25);
    const paramName = model.startsWith("nova-3") ? "keyterm" : "keywords";
    for (const kw of hotwords) {
      params.append(paramName, kw);
    }

    const url = `${baseUrl}?${params.toString()}`;
    this.onProgress({
      status: "loading",
      progress: 50,
      message: `Connecting to Deepgram ${model} cloud stream...`,
    });

    return new Promise((resolve) => {
      let settled = false;
      const finish = (res) => {
        if (!settled) {
          settled = true;
          resolve(res);
        }
      };

      const timeout = setTimeout(() => {
        this.stop();
        const err = "Timed out connecting to Deepgram WebSocket (check internet & API key).";
        this.onError(err);
        finish({ ok: false, error: err });
      }, 10000);

      try {
        // Deepgram natively authenticates standard WebSocket clients via ["token", apiKey] subprotocol
        const ws = new this._WebSocketCtor(url, ["token", apiKey]);
        ws.binaryType = "arraybuffer";
        this._ws = ws;

        ws.addEventListener("open", () => {
          clearTimeout(timeout);
          this._ready = true;
          this._lastText = "";
          this._keepAliveTimer = setInterval(() => {
            if (this._ws && this._ws.readyState === 1) {
              try {
                this._ws.send(JSON.stringify({ type: "KeepAlive" }));
              } catch (_) {}
            }
          }, 8000);

          this.onProgress({
            status: "ready",
            progress: 100,
            provider: "cloud",
            mode: "deepgram",
            message: `Deepgram ${model} Cloud Stream ready (~0% PC load)`,
          });
          finish({ ok: true, provider: "cloud", mode: "deepgram" });
        });

        ws.addEventListener("message", (evt) => {
          try {
            const payload = JSON.parse(typeof evt.data === "string" ? evt.data : String(evt.data));
            const alt =
              payload &&
              payload.channel &&
              Array.isArray(payload.channel.alternatives) &&
              payload.channel.alternatives[0];
            const transcript = alt && alt.transcript ? String(alt.transcript).trim() : "";
            if (!transcript) return;
            const isFinal = Boolean(payload.is_final || payload.speech_final);
            if (isFinal || transcript !== this._lastText) {
              this._lastText = isFinal ? "" : transcript;
              this.onTranscript({
                text: transcript,
                isFinal,
                pass: "cloud",
              });
            }
          } catch (_) {}
        });

        ws.addEventListener("error", () => {
          clearTimeout(timeout);
          const msg = "Deepgram WebSocket error — verify your API key and connection.";
          this.onError(msg);
          if (!this._ready) {
            this.stop();
            finish({ ok: false, error: msg });
          }
        });

        ws.addEventListener("close", () => {
          clearTimeout(timeout);
          this._ready = false;
          if (this._keepAliveTimer) {
            clearInterval(this._keepAliveTimer);
            this._keepAliveTimer = null;
          }
          if (!settled) {
            finish({ ok: false, error: "Deepgram connection closed before ready." });
          }
        });
      } catch (err) {
        clearTimeout(timeout);
        const msg = err && err.message ? err.message : String(err);
        this.onError(msg);
        finish({ ok: false, error: msg });
      }
    });
  }

  pushAudioFrame(pcmData, sampleRate) {
    if (!this._ready || !this._ws || this._ws.readyState !== 1 || !pcmData || pcmData.length === 0) {
      return;
    }
    const rate = Number(sampleRate) > 0 ? Number(sampleRate) : TARGET_RATE;
    const float32 = pcmData instanceof Float32Array ? pcmData : new Float32Array(pcmData);
    const pcm16k = resampleFloat32(float32, rate, TARGET_RATE);
    const buf = float32ToPcm16Buffer(pcm16k);
    try {
      this._ws.send(buf);
    } catch (_) {}
  }

  reset() {
    this._lastText = "";
  }

  stop() {
    this._ready = false;
    this._lastText = "";
    if (this._keepAliveTimer) {
      clearInterval(this._keepAliveTimer);
      this._keepAliveTimer = null;
    }
    if (this._ws) {
      try {
        if (this._ws.readyState === 1) {
          this._ws.send(JSON.stringify({ type: "CloseStream" }));
        }
        this._ws.close();
      } catch (_) {}
      this._ws = null;
    }
  }
}

module.exports = { DeepgramAsrEngine, float32ToPcm16Buffer };
