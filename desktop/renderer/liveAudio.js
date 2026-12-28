(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  const TARGET_SAMPLE_RATE = 16000;
  const CAPTURE_BUFFER_SIZE = 1024;                    // 64ms frames (down from 256ms)
  const SILENCE_RMS_THRESHOLD = 0.0075;
  const PARTIAL_INTERVAL_MS = 650;                     // Stream interim captions every ~650ms
  const MIN_PARTIAL_SAMPLES = TARGET_SAMPLE_RATE * 0.6; // Start emitting after 0.6s of speech
  const PAUSE_FINALIZE_MS = 280;                       // Finalize quickly on natural pause
  const MAX_WINDOW_SAMPLES = TARGET_SAMPLE_RATE * 4.5; // Commit & roll window at 4.5s
  const OVERLAP_SAMPLES = Math.floor(TARGET_SAMPLE_RATE * 0.2);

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

  function trimSilence(pcm) {
    const frame = 320; // 20ms
    let start = 0;
    let end = pcm.length;

    while (start + frame < end) {
      if (computeRms(pcm.subarray(start, start + frame)) >= SILENCE_RMS_THRESHOLD * 0.7) {
        break;
      }
      start += frame;
    }
    while (end - frame > start) {
      if (computeRms(pcm.subarray(end - frame, end)) >= SILENCE_RMS_THRESHOLD * 0.7) {
        break;
      }
      end -= frame;
    }
    // Keep tiny 60ms padding so word edges stay crisp
    const pad = 960;
    const s = Math.max(0, start - pad);
    const e = Math.min(pcm.length, end + pad);
    return pcm.subarray(s, e);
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
      this._lastEmitAt = 0;
      this._inFlight = false;
    }

    async start() {
      if (this.active) return true;

      this.onStatus("Starting low-latency system audio capture...");
      let stream = null;
      let captureKind = "system loopback";

      if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function") {
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({
            audio: true,
            video: true,
          });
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
      this._audioCtx = new AudioCtx({
        sampleRate: TARGET_SAMPLE_RATE,
        latencyHint: "interactive",
      });
      this._source = this._audioCtx.createMediaStreamSource(stream);

      this._processor = this._audioCtx.createScriptProcessor(CAPTURE_BUFFER_SIZE, 1, 1);
      this._muteGain = this._audioCtx.createGain();
      this._muteGain.gain.value = 0;

      this._buffers = [];
      this._sampleCount = 0;
      this._hasSpeech = false;
      this._lastVoiceAt = 0;
      this._lastEmitAt = 0;
      this._inFlight = false;

      const emitChunk = (pcm, isFinal) => {
        const trimmed = trimSilence(pcm);
        if (trimmed.length < 3200) return; // <200ms
        // Copy out of subarray so IPC structured clone transfers only trimmed bytes
        const copyBuf = new Float32Array(trimmed.length);
        copyBuf.set(trimmed);
        this._inFlight = true;
        Promise.resolve(this.onAudioChunk(copyBuf, { isFinal }))
          .catch(() => {})
          .finally(() => {
            this._inFlight = false;
          });
      };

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

        if (!this._hasSpeech) return;

        this._buffers.push(copy);
        this._sampleCount += copy.length;

        const silentPause =
          this._sampleCount >= MIN_PARTIAL_SAMPLES &&
          now - this._lastVoiceAt >= PAUSE_FINALIZE_MS;
        const hitMax = this._sampleCount >= MAX_WINDOW_SAMPLES;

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

          this._lastEmitAt = now;
          emitChunk(fullChunk, true);
          return;
        }

        // Streaming partial update every ~650ms while speech is ongoing (only when not busy)
        if (
          !this._inFlight &&
          this._sampleCount >= MIN_PARTIAL_SAMPLES &&
          now - this._lastEmitAt >= PARTIAL_INTERVAL_MS
        ) {
          const partialChunk = concatFloat32(this._buffers);
          this._lastEmitAt = now;
          emitChunk(partialChunk, false);
        }
      };

      this._source.connect(this._processor);
      this._processor.connect(this._muteGain);
      this._muteGain.connect(this._audioCtx.destination);

      this.active = true;
      this.onStatus(`Streaming (${captureKind})`);
      return true;
    }

    stop() {
      this.active = false;
      this._buffers = [];
      this._sampleCount = 0;
      this._hasSpeech = false;
      this._inFlight = false;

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
