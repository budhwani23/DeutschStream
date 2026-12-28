(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  const SILENCE_RMS_THRESHOLD = 0.004;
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

      this.onStatus("Starting native-rate system audio stream...");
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
      // Use the OS native sample rate (e.g. 48kHz on Windows WASAPI) and let
      // Sherpa-ONNX resample in C++ so there is zero sample-rate mismatch or aliasing!
      this._audioCtx = new AudioCtx({ latencyHint: "interactive" });
      const actualSampleRate = this._audioCtx.sampleRate || 48000;
      const bufferSize = actualSampleRate >= 44100 ? 4096 : 1024; // ~85ms at 48kHz, ~64ms at 16kHz

      this._source = this._audioCtx.createMediaStreamSource(stream);
      // Capture stereo (2 channels) and downmix cleanly to mono so panned movie dialogue is never lost
      this._processor = this._audioCtx.createScriptProcessor(bufferSize, 2, 1);
      this._muteGain = this._audioCtx.createGain();
      this._muteGain.gain.value = 0;
      this._lastVoiceAt = Date.now();

      this._processor.onaudioprocess = (event) => {
        if (!this.active) return;
        const buf = event.inputBuffer;
        const len = buf.length;
        const ch0 = buf.getChannelData(0);
        const mono = new Float32Array(len);

        if (buf.numberOfChannels >= 2) {
          const ch1 = buf.getChannelData(1);
          for (let i = 0; i < len; i++) {
            mono[i] = (ch0[i] + ch1[i]) * 0.5;
          }
        } else {
          mono.set(ch0);
        }

        const now = Date.now();
        if (computeRms(mono) >= SILENCE_RMS_THRESHOLD) {
          this._lastVoiceAt = now;
        }

        if (now - this._lastVoiceAt > SILENCE_IDLE_GATE_MS) {
          return;
        }

        this.onAudioFrame(mono, actualSampleRate);
      };

      this._source.connect(this._processor);
      this._processor.connect(this._muteGain);
      this._muteGain.connect(this._audioCtx.destination);

      this.active = true;
      this.onStatus(`Live (${captureKind} @ ${Math.round(actualSampleRate / 1000)}kHz)`);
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
