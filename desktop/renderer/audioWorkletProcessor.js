"use strict";

/**
 * Off-main-thread AudioWorkletProcessor for DeutschStream Live Audio.
 * - Downmixes stereo system loopback audio (L + R) * 0.5 -> mono so panned movie dialogue is preserved.
 * - Applies a gentle 1st-order ~80Hz high-pass filter to cut sub-bass rumble / explosions while keeping voices crisp.
 * - Accumulates ~80-85ms frames and transfers zero-copy Float32Array buffers to the renderer.
 */
class DeutschStreamCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this._targetFrameSize = Number(opts.frameSize) || 4096;
    this._buffer = new Float32Array(this._targetFrameSize);
    this._offset = 0;

    // 1st-order high-pass filter (~80Hz cutoff) to strip rumble/DC offset
    const fc = 80;
    const sr = typeof sampleRate === "number" && sampleRate > 0 ? sampleRate : 48000;
    const rc = 1 / (2 * Math.PI * fc);
    const dt = 1 / sr;
    this._hpAlpha = rc / (rc + dt);
    this._prevIn = 0;
    this._prevOut = 0;
  }

  process(inputs) {
    const input = inputs && inputs[0];
    if (!input || input.length === 0 || !input[0]) {
      return true;
    }

    const ch0 = input[0];
    const ch1 = input.length >= 2 ? input[1] : null;
    const len = ch0.length;

    let prevIn = this._prevIn;
    let prevOut = this._prevOut;
    const alpha = this._hpAlpha;

    for (let i = 0; i < len; i++) {
      const sample = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      const filtered = alpha * (prevOut + sample - prevIn);
      prevIn = sample;
      prevOut = filtered;

      this._buffer[this._offset++] = filtered;
      if (this._offset >= this._targetFrameSize) {
        const out = this._buffer;
        this.port.postMessage(out, [out.buffer]);
        this._buffer = new Float32Array(this._targetFrameSize);
        this._offset = 0;
      }
    }

    this._prevIn = prevIn;
    this._prevOut = prevOut;
    return true;
  }
}

registerProcessor("deutschstream-capture-processor", DeutschStreamCaptureProcessor);
