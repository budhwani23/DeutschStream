"use strict";

const { VlcBridge } = require("./vlcBridge");
const { MpvBridge } = require("./mpvBridge");
const { ManualBridge } = require("./manualBridge");

class SyncManager {
  constructor(settings, onState) {
    this.settings = settings || {};
    this.onState = onState || function () {};
    this.mode = this.settings.playerMode || "auto"; // "auto" | "vlc" | "mpv" | "manual"

    this.vlc = new VlcBridge({
      host: this.settings.vlcHost,
      port: this.settings.vlcPort,
      password: this.settings.vlcPassword,
    });
    this.mpv = new MpvBridge({
      socketPath: this.settings.mpvSocketPath,
    });
    this.manual = new ManualBridge();

    this.activeBridge = this.manual;
    this._timer = null;
    this._polling = false;
  }

  updateSettings(settings) {
    this.settings = { ...this.settings, ...(settings || {}) };
    if (settings.playerMode) this.mode = settings.playerMode;
    this.vlc.configure({
      host: this.settings.vlcHost,
      port: this.settings.vlcPort,
      password: this.settings.vlcPassword,
    });
    this.mpv.configure({
      socketPath: this.settings.mpvSocketPath,
    });
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => this._tick(), 250);
    this._tick();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this.mpv.disconnect();
  }

  async _tick() {
    if (this._polling) return;
    this._polling = true;

    try {
      let state = null;

      if (this.mode === "mpv") {
        state = await this.mpv.poll();
        this.activeBridge = this.mpv;
      } else if (this.mode === "vlc") {
        state = await this.vlc.poll();
        this.activeBridge = this.vlc;
      } else if (this.mode === "manual") {
        state = await this.manual.poll();
        this.activeBridge = this.manual;
      } else {
        // Auto mode: prefer mpv -> VLC -> Manual fallback
        const mpvState = await this.mpv.poll();
        if (mpvState.connected) {
          state = mpvState;
          this.activeBridge = this.mpv;
        } else {
          const vlcState = await this.vlc.poll();
          if (vlcState.connected) {
            state = vlcState;
            this.activeBridge = this.vlc;
          } else {
            state = await this.manual.poll();
            this.activeBridge = this.manual;
          }
        }
      }

      this.onState(state);
    } finally {
      this._polling = false;
    }
  }

  async pause() {
    try {
      await this.activeBridge.pause();
    } catch (_) {}
  }

  async play() {
    try {
      await this.activeBridge.play();
    } catch (_) {}
  }

  async seek(seconds) {
    try {
      await this.activeBridge.seek(seconds);
    } catch (_) {}
  }

  async setPlaybackRate(rate) {
    try {
      await this.activeBridge.setPlaybackRate(rate);
    } catch (_) {}
  }
}

module.exports = { SyncManager };
