(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  // Sensitive thresholds so low headphone/YouTube volumes (15-30% Windows volume) are always captured
  const DIGITAL_SILENCE_RMS = 0.00005;
  const SILENCE_IDLE_GATE_MS = 4000;
  const AGC_MIN_SPEECH_RMS = 0.0008;
  const TARGET_SPEECH_RMS = 0.08;
  const MAX_AGC_GAIN = 8.0;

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
      this.onLevel = opts.onLevel || function () {};

      this.active = false;
      this._stream = null;
      this._audioCtx = null;
      this._source = null;
      this._processor = null;
      this._muteGain = null;
      this._lastSignalAt = 0;
      this._lastLevelAt = 0;
      this._peakRmsSinceLevel = 0;
      this._agcGain = 1.0;
      this._captureKind = "system loopback";
      this._sampleRate = 48000;
    }

    async _acquireDisplayStream() {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== "function") {
        return null;
      }

      // 1. Preferred: system loopback with WebRTC voice filters disabled + tiny 1fps dummy video
      //    (Do NOT stop the video track on Chromium/Electron 39+, as stopping video can mute loopback!)
      const attempts = [
        {
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          video: { width: { max: 32 }, height: { max: 32 }, frameRate: { max: 1 } },
        },
        {
          audio: true,
          video: true,
        },
      ];

      for (const constraints of attempts) {
        try {
          const s = await navigator.mediaDevices.getDisplayMedia(constraints);
          if (s && s.getAudioTracks().length > 0) {
            // Mute/disable video tracks instead of calling .stop() so Windows WASAPI loopback stays alive
            s.getVideoTracks().forEach((t) => {
              try {
                t.enabled = false;
              } catch (_) {}
            });
            return s;
          }
          if (s) {
            s.getTracks().forEach((t) => {
              try {
                t.stop();
              } catch (_) {}
            });
          }
        } catch (_) {}
      }
      return null;
    }

    async start() {
      if (this.active) return true;

      this.onStatus("Starting native-rate system audio stream...");
      let stream = await this._acquireDisplayStream();
      let captureKind = "system loopback";

      if (!stream && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function") {
        captureKind = "mic";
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
      this._captureKind = captureKind;

      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      this._audioCtx = new AudioCtx({ latencyHint: "interactive" });
      if (this._audioCtx.state === "suspended") {
        try {
          await this._audioCtx.resume();
        } catch (_) {}
      }
      this._audioCtx.onstatechange = () => {
        if (this.active && this._audioCtx && this._audioCtx.state === "suspended") {
          this._audioCtx.resume().catch(() => {});
        }
      };

      const actualSampleRate = this._audioCtx.sampleRate || 48000;
      this._sampleRate = actualSampleRate;
      const bufferSize = actualSampleRate >= 44100 ? 4096 : 1024;

      this._source = this._audioCtx.createMediaStreamSource(stream);
      this._processor = this._audioCtx.createScriptProcessor(bufferSize, 2, 1);
      this._muteGain = this._audioCtx.createGain();
      this._muteGain.gain.value = 0;
      this._lastSignalAt = Date.now();
      this._lastLevelAt = Date.now();
      this._peakRmsSinceLevel = 0;
      this._agcGain = 1.0;

      this._processor.onaudioprocess = (event) => {
        if (!this.active) return;
        const buf = event.inputBuffer;
        const len = buf.length;
        const ch0 = buf.getChannelData(0);
        const mono = new Float32Array(len);

        if (buf.numberOfChannels >= 2) {
          const ch1 = buf.getChannelData(1);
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

        const rawRms = computeRms(mono);
        const now = Date.now();
        if (rawRms >= DIGITAL_SILENCE_RMS) {
          this._lastSignalAt = now;
        }
        if (rawRms > this._peakRmsSinceLevel) {
          this._peakRmsSinceLevel = rawRms;
        }

        // Report live signal status to HUD pill every 1.2s
        if (now - this._lastLevelAt >= 1200) {
          this.onLevel({
            rms: this._peakRmsSinceLevel,
            hasAudio: this._peakRmsSinceLevel >= DIGITAL_SILENCE_RMS * 2,
            captureKind: this._captureKind,
            sampleRate: this._sampleRate,
          });
          this._peakRmsSinceLevel = 0;
          this._lastLevelAt = now;
        }

        // Normalize quiet headphone/YouTube volumes smoothly up to optimal speech RMS
        if (rawRms >= AGC_MIN_SPEECH_RMS) {
          const desired = Math.min(MAX_AGC_GAIN, Math.max(1.0, TARGET_SPEECH_RMS / rawRms));
          const alpha = desired < this._agcGain ? 0.35 : 0.08;
          this._agcGain = this._agcGain * (1 - alpha) + desired * alpha;
        } else if (rawRms < DIGITAL_SILENCE_RMS) {
          this._agcGain = this._agcGain * 0.92 + 1.0 * 0.08;
        }

        if (this._agcGain > 1.02) {
          const g = this._agcGain;
          for (let i = 0; i < len; i++) {
            const scaled = mono[i] * g;
            mono[i] = scaled > 0.98 ? 0.98 : scaled < -0.98 ? -0.98 : scaled;
          }
        }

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
