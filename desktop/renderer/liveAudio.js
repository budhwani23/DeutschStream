(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  const TARGET_SAMPLE_RATE = 16000;
  const CAPTURE_BUFFER_SIZE = 1024; // 64ms incremental streaming frames
  const SILENCE_RMS_THRESHOLD = 0.005;
  const SILENCE_IDLE_GATE_MS = 1800; // Stop sending frames after 1.8s silence -> 0% idle CPU

  function computeRms(float32) {
    let sum = 0;
    for (let i = 0; i < float32.length; i++) {
      const v = float32[i];
      sum += v * v;
    }
    return Math.sqrt(sum / (float32.length || 1));
  }

  class LiveAudioCapturer {
    constructor(options) {
      const opts = options || {};
      this.onAudioFrame = opts.onAudioFrame || function () {};
      this.onStatus = opts.onStatus || function () {};

      this.active = false;
      this._stream = null;
      this._audioCtx = null;
      this._source = null;
      this._processor = null;
      this._muteGain = null;
      this._lastVoiceAt = 0;
    }

    async start() {
      if (this.active) return true;

      this.onStatus("Starting low-latency system audio stream...");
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
      this._lastVoiceAt = Date.now();

      this._processor.onaudioprocess = (event) => {
        if (!this.active) return;
        const input = event.inputBuffer.getChannelData(0);
        const now = Date.now();

        if (computeRms(input) >= SILENCE_RMS_THRESHOLD) {
          this._lastVoiceAt = now;
        }

        // Keep sending trailing silence up to 1.8s so Kaldi endpoint detector fires cleanly,
        // then gate frames during extended silence so idle CPU stays at 0%.
        if (now - this._lastVoiceAt > SILENCE_IDLE_GATE_MS) {
          return;
        }

        const copy = new Float32Array(input.length);
        copy.set(input);
        this.onAudioFrame(copy);
      };

      this._source.connect(this._processor);
      this._processor.connect(this._muteGain);
      this._muteGain.connect(this._audioCtx.destination);

      this.active = true;
      this.onStatus(`Live (${captureKind})`);
      return true;
    }

    stop() {
      this.active = false;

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
