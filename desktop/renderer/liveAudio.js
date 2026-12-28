(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  const TARGET_SAMPLE_RATE = 16000;
  const SILENCE_RMS_THRESHOLD = 0.008;
  const MIN_SPEECH_SAMPLES = TARGET_SAMPLE_RATE * 1.2; // 1.2s
  const MAX_CHUNK_SAMPLES = TARGET_SAMPLE_RATE * 3.2;  // 3.2s
  const PAUSE_FLUSH_MS = 420;                          // Flush on brief speech pause
  const OVERLAP_SAMPLES = Math.floor(TARGET_SAMPLE_RATE * 0.25);

  function computeRms(float32) {
    let sum = 0;
    for (let i = 0; i < float32.length; i++) {
      const v = float32[i];
      sum += v * v;
    }
    return Math.sqrt(sum / (float32.length || 1));
  }

  function concatFloat32(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  class LiveAudioCapturer {
    constructor(options) {
      const opts = options || {};
      this.onAudioChunk = opts.onAudioChunk || function () {};
      this.onStatus = opts.onStatus || function () {};

      this.active = false;
      this._stream = null;
      this._audioCtx = null;
      this._source = null;
      this._processor = null;
      this._muteGain = null;

      this._buffers = [];
      this._sampleCount = 0;
      this._hasSpeech = false;
      this._lastVoiceAt = 0;
    }

    async start() {
      if (this.active) return true;

      this.onStatus("Starting system audio capture...");
      let stream = null;
      let captureKind = "system loopback";

      // 1. Primary: Electron DisplayMedia loopback (WASAPI on Win, ScreenCaptureKit on macOS 13+, PipeWire/Pulse on Linux)
      if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function") {
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({
            audio: true,
            video: true,
          });
          // Stop video track immediately — we only need the loopback audio track!
          stream.getVideoTracks().forEach((t) => {
            try {
              t.stop();
            } catch (_) {}
          });
          if (stream.getAudioTracks().length === 0) {
            stream = null;
          }
        } catch (_) {
          stream = null;
        }
      }

      // 2. Fallback: default audio input / virtual audio cable (e.g. BlackHole / Stereo Mix / Monitor)
      if (!stream && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function") {
        captureKind = "audio input";
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
      }

      if (!stream || stream.getAudioTracks().length === 0) {
        throw new Error("Could not capture system or microphone audio.");
      }

      this._stream = stream;
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      this._audioCtx = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
      this._source = this._audioCtx.createMediaStreamSource(stream);

      // 4096 samples @ 16kHz ~= 256ms per callback
      this._processor = this._audioCtx.createScriptProcessor(4096, 1, 1);
      this._muteGain = this._audioCtx.createGain();
      this._muteGain.gain.value = 0;

      this._buffers = [];
      this._sampleCount = 0;
      this._hasSpeech = false;
      this._lastVoiceAt = 0;

      this._processor.onaudioprocess = (event) => {
        if (!this.active) return;
        const input = event.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);

        const rms = computeRms(copy);
        const now = Date.now();

        if (rms >= SILENCE_RMS_THRESHOLD) {
          this._hasSpeech = true;
          this._lastVoiceAt = now;
        }

        if (this._hasSpeech) {
          this._buffers.push(copy);
          this._sampleCount += copy.length;

          const silentPause =
            this._sampleCount >= MIN_SPEECH_SAMPLES &&
            now - this._lastVoiceAt >= PAUSE_FLUSH_MS;
          const hitMax = this._sampleCount >= MAX_CHUNK_SAMPLES;

          if (silentPause || hitMax) {
            const fullChunk = concatFloat32(this._buffers);

            if (hitMax && fullChunk.length > OVERLAP_SAMPLES) {
              const tail = fullChunk.slice(fullChunk.length - OVERLAP_SAMPLES);
              this._buffers = [tail];
              this._sampleCount = tail.length;
            } else {
              this._buffers = [];
              this._sampleCount = 0;
              this._hasSpeech = false;
            }

            this.onAudioChunk(fullChunk);
          }
        }
      };

      this._source.connect(this._processor);
      this._processor.connect(this._muteGain);
      this._muteGain.connect(this._audioCtx.destination);

      this.active = true;
      this.onStatus(`Listening (${captureKind})`);
      return true;
    }

    stop() {
      this.active = false;
      this._buffers = [];
      this._sampleCount = 0;
      this._hasSpeech = false;

      if (this._processor) {
        try {
          this._processor.disconnect();
        } catch (_) {}
        this._processor = null;
      }
      if (this._source) {
        try {
          this._source.disconnect();
        } catch (_) {}
        this._source = null;
      }
      if (this._muteGain) {
        try {
          this._muteGain.disconnect();
        } catch (_) {}
        this._muteGain = null;
      }
      if (this._audioCtx) {
        try {
          this._audioCtx.close();
        } catch (_) {}
        this._audioCtx = null;
      }
      if (this._stream) {
        this._stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch (_) {}
        });
        this._stream = null;
      }
    }
  }

  DS.LiveAudioCapturer = LiveAudioCapturer;
})(typeof globalThis !== "undefined" ? globalThis : window);
