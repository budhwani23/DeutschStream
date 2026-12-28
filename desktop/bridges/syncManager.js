"use strict";

const { VlcBridge } = require("./vlcBridge");
const { MpvBridge } = require("./mpvBridge");
const { KodiBridge } = require("./kodiBridge");
const { ManualBridge } = require("./manualBridge");

class SyncManager {
  constructor(settings, onState) {
    this.settings = settings || {};
    this.onState = onState || function () {};
    this.mode = this.settings.playerMode || "auto"; // "auto" | "vlc" | "mpv" | "kodi" | "manual"

    this.vlc = new VlcBridge({
      host: this.settings.vlcHost,
      port: this.settings.vlcPort,
      password: this.settings.vlcPassword,
    });
    this.mpv = new MpvBridge({
      socketPath: this.settings.mpvSocketPath,
    });
    this.kodi = new KodiBridge({
      host: this.settings.kodiHost,
      port: this.settings.kodiPort,
      username: this.settings.kodiUser,
      password: this.settings.kodiPassword,
    });
    this.manual = new ManualBridge();

    this.activeBridge = this.manual;
    this._timer = null;
    this._polling = false;
    this._paused = false;
    this._lastProbeAt = 0;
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
    this.kodi.configure({
      host: this.settings.kodiHost,
      port: this.settings.kodiPort,
      username: this.settings.kodiUser,
      password: this.settings.kodiPassword,
    });
    this._lastProbeAt = 0;
  }

  setPaused(paused) {
    this._paused = Boolean(paused);
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => this._tick(), 150);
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
    if (this._polling || this._paused) return;
    this._polling = true;

    try {
      let state = null;
      const now = Date.now();
      const shouldProbeDisconnected = now - this._lastProbeAt >= 2000;

      if (this.mode === "mpv") {
        if (this.mpv.connected || shouldProbeDisconnected) {
          this._lastProbeAt = now;
          state = await this.mpv.poll();
        }
        this.activeBridge = this.mpv;
      } else if (this.mode === "vlc") {
        if (this.vlc.connected || shouldProbeDisconnected) {
          this._lastProbeAt = now;
          state = await this.vlc.poll();
        }
        this.activeBridge = this.vlc;
      } else if (this.mode === "kodi") {
        if (this.kodi.connected || shouldProbeDisconnected) {
          this._lastProbeAt = now;
          state = await this.kodi.poll();
        }
        this.activeBridge = this.kodi;
      } else if (this.mode === "manual") {
        state = await this.manual.poll();
        this.activeBridge = this.manual;
      } else {
        // Auto mode: poll connected player fast (150ms), probe disconnected players every 2s
        if (this.mpv.connected) {
          state = await this.mpv.poll();
          this.activeBridge = this.mpv;
        } else if (this.vlc.connected) {
          state = await this.vlc.poll();
          this.activeBridge = this.vlc;
        } else if (this.kodi.connected) {
          state = await this.kodi.poll();
          this.activeBridge = this.kodi;
        } else if (shouldProbeDisconnected) {
          this._lastProbeAt = now;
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
              const kodiState = await this.kodi.poll();
              if (kodiState.connected) {
                state = kodiState;
                this.activeBridge = this.kodi;
              } else {
                state = await this.manual.poll();
                this.activeBridge = this.manual;
              }
            }
          }
        } else {
          state = await this.manual.poll();
          this.activeBridge = this.manual;
        }
      }

      if (state) {
        this.onState(state);
      }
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
