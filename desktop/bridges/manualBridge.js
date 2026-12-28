"use strict";

class ManualBridge {
  constructor() {
    this.time = 0;
    this.duration = 0;
    this.paused = true;
    this.rate = 1.0;
    this.offset = 0; // subtitle timing offset in seconds
    this.filename = "Manual Sync";
    this._lastTickAt = Date.now();
    this._endedFired = false;
  }

  setDuration(seconds) {
    this.duration = Math.max(0, Number(seconds) || 0);
    this._endedFired = false;
  }

  setFilename(name) {
    this.filename = name || "Manual Sync";
  }

  nudgeOffset(deltaSeconds) {
    this.offset = Math.round((this.offset + Number(deltaSeconds || 0)) * 100) / 100;
    return this.offset;
  }

  _advanceClock() {
    const now = Date.now();
    const dt = (now - this._lastTickAt) / 1000;
    this._lastTickAt = now;
    if (!this.paused && dt > 0 && dt < 5) {
      this.time += dt * this.rate;
      if (this.duration > 0 && this.time >= this.duration) {
        this.time = this.duration;
        this.paused = true;
        this._endedFired = true;
      }
    }
  }

  async poll() {
    this._advanceClock();
    const ended = this._endedFired;
    if (this._endedFired) this._endedFired = false;
    return {
      connected: true,
      player: "manual",
      time: Math.max(0, this.time + this.offset),
      rawTime: this.time,
      offset: this.offset,
      duration: this.duration,
      paused: this.paused,
      ended,
      rate: this.rate,
      filename: this.filename,
      liveCue: null,
    };
  }

  async pause() {
    this._advanceClock();
    this.paused = true;
  }

  async play() {
    this._lastTickAt = Date.now();
    this._endedFired = false;
    this.paused = false;
  }

  async seek(seconds) {
    this._lastTickAt = Date.now();
    this.time = Math.max(0, Number(seconds) || 0);
    this._endedFired = false;
  }

  async setPlaybackRate(rate) {
    this._advanceClock();
    this.rate = Math.min(2.0, Math.max(0.5, Number(rate) || 1.0));
  }
}

module.exports = { ManualBridge };
