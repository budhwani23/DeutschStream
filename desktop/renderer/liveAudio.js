(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  // Sensitive silence gate + smart peak-limited speech leveler (never pumps background silence)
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
      this.continuousStream = Boolean(opts.continuousStream);
      this._stream = null;
      this._audioCtx = null;
      this._source = null;
      this._workletNode = null;
      this._scriptNode = null;
      this._muteGain = null;
      this._lastSignalAt = 0;
      this._lastLevelAt = 0;
      this._peakRmsSinceLevel = 0;
      this._agcGain = 1.0;
      this._sampleRate = 48000;
      this._hpPrevIn = 0;
      this._hpPrevOut = 0;
    }

    async _acquireDisplayStream() {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== "function") {
        return null;
      }

      // Preferred: system loopback with WebRTC voice-call DSP disabled + tiny 1fps dummy video.
      // IMPORTANT: Never stop the video track on Chromium/Electron 39+, as stopping it mutes loopback!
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
          const stream = await navigator.mediaDevices.getDisplayMedia(constraints);
          if (stream && stream.getAudioTracks().length > 0) {
            // Reinforce WebRTC DSP bypass directly on the captured audio track
            const track = stream.getAudioTracks()[0];
            if (track && typeof track.applyConstraints === "function") {
              track
                .applyConstraints({
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                })
                .catch(() => {});
            }
            return stream;
          }
          if (stream) {
            stream.getTracks().forEach((t) => {
              try {
                t.stop();
              } catch (_) {}
            });
          }
        } catch (_) {}
      }
      return null;
    }

    setContinuousStream(enabled) {
      this.continuousStream = Boolean(enabled);
    }

    _processMonoFrame(mono, sampleRate) {
      if (!this.active || !mono || mono.length === 0) return;

      const rms = computeRms(mono);
      const now = Date.now();

      if (rms > this._peakRmsSinceLevel) this._peakRmsSinceLevel = rms;
      if (now - this._lastLevelAt >= 350) {
        this._lastLevelAt = now;
        this.onLevel(this._peakRmsSinceLevel);
        this._peakRmsSinceLevel = 0;
      }

      if (rms >= DIGITAL_SILENCE_RMS) {
        this._lastSignalAt = now;
      }

      if (!this.continuousStream && now - this._lastSignalAt > SILENCE_IDLE_GATE_MS) {
        return;
      }

      // Smart peak-limited RMS leveler: gently boosts quiet dialogue without amplifying silence
      let desiredGain = 1.0;
      if (rms >= AGC_MIN_SPEECH_RMS) {
        desiredGain = Math.min(MAX_AGC_GAIN, Math.max(1.0, TARGET_SPEECH_RMS / rms));
      } else {
        // Decay smoothly back toward unity gain during quiet pauses
        desiredGain = 1.0;
      }
      const smooth = desiredGain > this._agcGain ? 0.15 : 0.08;
      this._agcGain = this._agcGain + (desiredGain - this._agcGain) * smooth;

      let out = mono;
      if (this._agcGain > 1.05) {
        out = new Float32Array(mono.length);
        const g = this._agcGain;
        for (let i = 0; i < mono.length; i++) {
          const v = mono[i] * g;
          // Soft clip protection prevents distortion on sudden loud dialogue peaks
          out[i] = v > 0.92 || v < -0.92 ? Math.tanh(v) : v;
        }
      }

      this.onAudioFrame(out, sampleRate);
    }

    async start() {
      if (this.active) return true;

      this.onStatus("Starting clean AudioWorklet system audio stream...");
      let stream = await this._acquireDisplayStream();
      let captureKind = "system loopback";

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
      // Native OS sample rate (e.g. 48kHz on Windows WASAPI) avoids Chromium resampling artifacts
      this._audioCtx = new AudioCtx({ latencyHint: "interactive" });
      if (this._audioCtx.state === "suspended") {
        await this._audioCtx.resume();
      }

      const actualSampleRate = this._audioCtx.sampleRate || 48000;
      this._sampleRate = actualSampleRate;
      // Ultra-low-latency 32ms chunks (1536 @ 48kHz = 12x128 AudioWorklet quanta & exact 3:1 -> 512 @ 16kHz)
      const workletFrameSize = actualSampleRate >= 44100 ? 1536 : 512;
      const scriptFrameSize = actualSampleRate >= 44100 ? 2048 : 512;

      this._source = this._audioCtx.createMediaStreamSource(stream);
      this._muteGain = this._audioCtx.createGain();
      this._muteGain.gain.value = 0;
      this._lastSignalAt = Date.now();
      this._agcGain = 1.0;

      let usedWorklet = false;
      if (this._audioCtx.audioWorklet && typeof global.AudioWorkletNode === "function") {
        try {
          await this._audioCtx.audioWorklet.addModule("audioWorkletProcessor.js");
          this._workletNode = new global.AudioWorkletNode(
            this._audioCtx,
            "deutschstream-capture-processor",
            {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              channelCount: 2,
              channelCountMode: "explicit",
              processorOptions: { frameSize: workletFrameSize },
            }
          );
          this._workletNode.port.onmessage = (evt) => {
            if (!this.active || !evt.data) return;
            const mono =
              evt.data instanceof Float32Array ? evt.data : new Float32Array(evt.data);
            this._processMonoFrame(mono, actualSampleRate);
          };
          this._source.connect(this._workletNode);
          this._workletNode.connect(this._muteGain);
          this._muteGain.connect(this._audioCtx.destination);
          usedWorklet = true;
        } catch (_) {
          usedWorklet = false;
        }
      }

      // Graceful fallback to ScriptProcessorNode if AudioWorklet is unavailable
      if (!usedWorklet) {
        this._scriptNode = this._audioCtx.createScriptProcessor(scriptFrameSize, 2, 1);
        const rc = 1 / (2 * Math.PI * 80);
        const dt = 1 / actualSampleRate;
        const alpha = rc / (rc + dt);
        this._hpPrevIn = 0;
        this._hpPrevOut = 0;

        this._scriptNode.onaudioprocess = (event) => {
          if (!this.active) return;
          const buf = event.inputBuffer;
          const len = buf.length;
          const ch0 = buf.getChannelData(0);
          const ch1 = buf.numberOfChannels >= 2 ? buf.getChannelData(1) : null;
          const mono = new Float32Array(len);
          let pIn = this._hpPrevIn;
          let pOut = this._hpPrevOut;
          for (let i = 0; i < len; i++) {
            const s = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
            const f = alpha * (pOut + s - pIn);
            pIn = s;
            pOut = f;
            mono[i] = f;
          }
          this._hpPrevIn = pIn;
          this._hpPrevOut = pOut;
          this._processMonoFrame(mono, actualSampleRate);
        };
        this._source.connect(this._scriptNode);
        this._scriptNode.connect(this._muteGain);
        this._muteGain.connect(this._audioCtx.destination);
      }

      this.active = true;
      const pipeLabel = usedWorklet ? "AudioWorklet" : "ScriptProcessor";
      this.onStatus(
        `Live (${captureKind}, ${pipeLabel} @ ${Math.round(actualSampleRate / 1000)}kHz)`
      );
      return true;
    }

    stop() {
      this.active = false;

      if (this._workletNode) {
        try {
          this._workletNode.port.onmessage = null;
          this._workletNode.disconnect();
        } catch (_) {}
        this._workletNode = null;
      }
      if (this._scriptNode) {
        try {
          this._scriptNode.onaudioprocess = null;
          this._scriptNode.disconnect();
        } catch (_) {}
        this._scriptNode = null;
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
