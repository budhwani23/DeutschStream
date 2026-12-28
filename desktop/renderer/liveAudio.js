(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  // Only gate true digital silence (3.5s) and avoid boosting background hum
  const DIGITAL_SILENCE_RMS = 0.00015;
  const SILENCE_IDLE_GATE_MS = 3500;
  const AGC_MIN_SPEECH_RMS = 0.006;
  const TARGET_SPEECH_RMS = 0.075;
  const MAX_AGC_GAIN = 4.0;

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
      this._lastSignalAt = 0;
      this._agcGain = 1.0;
    }

    async start() {
      if (this.active) return true;

      this.onStatus("Starting native-rate system audio stream...");
      let stream = null;
      let captureKind = "system loopback";

      if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function") {
        try {
          // Explicitly disable WebRTC echoCancellation / noiseSuppression / AGC so
          // Chromium doesn't garble system loopback movie/YouTube audio!
          stream = await navigator.mediaDevices.getDisplayMedia({
            audio: {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              channelCount: 2,
            },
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
      // Use native OS sample rate (e.g. 48kHz on Windows WASAPI) and resample in C++ via Sherpa-ONNX
      this._audioCtx = new AudioCtx({ latencyHint: "interactive" });
      const actualSampleRate = this._audioCtx.sampleRate || 48000;
      const bufferSize = actualSampleRate >= 44100 ? 4096 : 1024;

      this._source = this._audioCtx.createMediaStreamSource(stream);
      this._processor = this._audioCtx.createScriptProcessor(bufferSize, 2, 1);
      this._muteGain = this._audioCtx.createGain();
      this._muteGain.gain.value = 0;
      this._lastSignalAt = Date.now();
      this._agcGain = 1.0;

      this._processor.onaudioprocess = (event) => {
        if (!this.active) return;
        const buf = event.inputBuffer;
        const len = buf.length;
        const ch0 = buf.getChannelData(0);
        const mono = new Float32Array(len);

        if (buf.numberOfChannels >= 2) {
          const ch1 = buf.getChannelData(1);
          // Check whether right channel carries audio (avoid -6dB loss on mono-in-ch0 streams)
          let ch1Energy = 0;
          for (let i = 0; i < len; i += 8) {
            ch1Energy += ch1[i] * ch1[i];
          }
          if (ch1Energy > 1e-10) {
            for (let i = 0; i < len; i++) {
              mono[i] = (ch0[i] + ch1[i]) * 0.5;
            }
          } else {
            mono.set(ch0);
          }
        } else {
          mono.set(ch0);
        }

        const rms = computeRms(mono);
        const now = Date.now();
        if (rms >= DIGITAL_SILENCE_RMS) {
          this._lastSignalAt = now;
        }

        // Gentle Automatic Gain Control only for real audible speech (never pumps quiet room hum!)
        if (rms >= AGC_MIN_SPEECH_RMS) {
          const desired = Math.min(MAX_AGC_GAIN, Math.max(1.0, TARGET_SPEECH_RMS / rms));
          const alpha = desired < this._agcGain ? 0.35 : 0.06;
          this._agcGain = this._agcGain * (1 - alpha) + desired * alpha;
        } else if (rms < DIGITAL_SILENCE_RMS) {
          this._agcGain = this._agcGain * 0.92 + 1.0 * 0.08;
        }

        if (this._agcGain > 1.02) {
          const g = this._agcGain;
          for (let i = 0; i < len; i++) {
            const scaled = mono[i] * g;
            mono[i] = scaled > 0.98 ? 0.98 : scaled < -0.98 ? -0.98 : scaled;
          }
        }

        // Stop sending frames after 3s of true digital silence (Silero VAD has already flushed!)
        if (now - this._lastSignalAt > SILENCE_IDLE_GATE_MS) {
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
