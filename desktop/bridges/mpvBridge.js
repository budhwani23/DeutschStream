"use strict";

const net = require("net");
const path = require("path");

class MpvBridge {
  constructor(options) {
    const opts = options || {};
    this.socketPath =
      opts.socketPath ||
      (process.platform === "win32" ? "\\\\.\\pipe\\mpvsocket" : "/tmp/mpvsocket");
    this.socket = null;
    this.connected = false;
    this._buffer = "";
    this._nextReqId = 1;
    this._pending = new Map();
    this._connecting = false;
    this.lastTime = 0;
    this.lastDuration = 0;
    this.wasPlaying = false;
  }

  configure(opts) {
    if (opts && opts.socketPath && opts.socketPath !== this.socketPath) {
      this.disconnect();
      this.socketPath = opts.socketPath;
    }
  }

  disconnect() {
    if (this.socket) {
      try {
        this.socket.destroy();
      } catch (_) {}
      this.socket = null;
    }
    this.connected = false;
    this._connecting = false;
    for (const { reject, timer } of this._pending.values()) {
      clearTimeout(timer);
      reject(new Error("mpv disconnected"));
    }
    this._pending.clear();
  }

  _ensureConnected() {
    if (this.connected && this.socket && !this.socket.destroyed) {
      return Promise.resolve(true);
    }
    if (this._connecting) {
      return Promise.resolve(false);
    }

    this._connecting = true;
    return new Promise((resolve) => {
      const sock = net.createConnection(this.socketPath);
      const connectTimer = setTimeout(() => {
        sock.destroy();
        this._connecting = false;
        resolve(false);
      }, 400);

      sock.on("connect", () => {
        clearTimeout(connectTimer);
        this.socket = sock;
        this.connected = true;
        this._connecting = false;
        this._buffer = "";
        resolve(true);
      });

      sock.on("data", (chunk) => {
        this._buffer += chunk.toString("utf8");
        let idx;
        while ((idx = this._buffer.indexOf("\n")) >= 0) {
          const line = this._buffer.slice(0, idx).trim();
          this._buffer = this._buffer.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.request_id && this._pending.has(msg.request_id)) {
              const entry = this._pending.get(msg.request_id);
              clearTimeout(entry.timer);
              this._pending.delete(msg.request_id);
              entry.resolve(msg);
            }
          } catch (_) {}
        }
      });

      sock.on("error", () => {
        clearTimeout(connectTimer);
        this.disconnect();
        resolve(false);
      });

      sock.on("close", () => {
        clearTimeout(connectTimer);
        this.disconnect();
      });
    });
  }

  _command(cmdArray) {
    return new Promise((resolve, reject) => {
      if (!this.connected || !this.socket || this.socket.destroyed) {
        return reject(new Error("mpv not connected"));
      }
      const reqId = this._nextReqId++;
      const payload = JSON.stringify({ command: cmdArray, request_id: reqId }) + "\n";
      const timer = setTimeout(() => {
        this._pending.delete(reqId);
        reject(new Error("mpv command timeout"));
      }, 500);

      this._pending.set(reqId, { resolve, reject, timer });
      try {
        this.socket.write(payload);
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(reqId);
        reject(err);
      }
    });
  }

  async _getProp(name) {
    try {
      const resp = await this._command(["get_property", name]);
      return resp && resp.error === "success" ? resp.data : null;
    } catch (_) {
      return null;
    }
  }

  async poll() {
    const ok = await this._ensureConnected();
    if (!ok) {
      return {
        connected: false,
        player: "mpv",
        time: 0,
        duration: 0,
        paused: true,
        ended: false,
        rate: 1.0,
        filename: "",
        liveCue: null,
      };
    }

    try {
      const [
        timePos,
        duration,
        paused,
        speed,
        filename,
        rawPath,
        workingDir,
        eofReached,
        subText,
        subStart,
        subEnd,
      ] = await Promise.all([
        this._getProp("time-pos"),
        this._getProp("duration"),
        this._getProp("pause"),
        this._getProp("speed"),
        this._getProp("filename"),
        this._getProp("path"),
        this._getProp("working-directory"),
        this._getProp("eof-reached"),
        this._getProp("sub-text"),
        this._getProp("sub-start"),
        this._getProp("sub-end"),
      ]);

      const time = Number(timePos) || 0;
      const dur = Number(duration) || 0;
      const isPaused = Boolean(paused);
      const ended =
        Boolean(eofReached) ||
        (this.wasPlaying && dur > 5 && time >= dur - 0.5 && isPaused);

      if (!isPaused) this.wasPlaying = true;
      if (ended) this.wasPlaying = false;
      this.lastTime = time;
      if (dur > 0) this.lastDuration = dur;

      let filePath = "";
      if (typeof rawPath === "string" && rawPath && !/^https?:\/\//i.test(rawPath)) {
        filePath =
          path.isAbsolute(rawPath) || !workingDir
            ? rawPath
            : path.resolve(workingDir, rawPath);
      }

      // mpv natively exposes embedded MKV/ASS/SRT sub-text!
      const cleanSub = typeof subText === "string" ? subText.replace(/\r?\n+/g, " ").trim() : "";
      const liveCue = cleanSub
        ? {
            startTime: Number.isFinite(Number(subStart)) ? Number(subStart) : time,
            endTime: Number.isFinite(Number(subEnd)) ? Number(subEnd) : time + 3,
            text: cleanSub,
          }
        : null;

      return {
        connected: true,
        player: "mpv",
        time,
        duration: dur,
        paused: isPaused,
        ended,
        rate: Number(speed) || 1.0,
        filename: filename || "",
        filePath,
        liveCue,
      };
    } catch (_) {
      this.disconnect();
      return {
        connected: false,
        player: "mpv",
        time: 0,
        duration: 0,
        paused: true,
        ended: false,
        rate: 1.0,
        filename: "",
        liveCue: null,
      };
    }
  }

  async pause() {
    await this._command(["set_property", "pause", true]);
  }

  async play() {
    await this._command(["set_property", "pause", false]);
  }

  async seek(seconds) {
    const target = Math.max(0, Number(seconds) || 0);
    await this._command(["seek", target, "absolute"]);
  }

  async setPlaybackRate(rate) {
    const r = Math.min(2.0, Math.max(0.5, Number(rate) || 1.0));
    await this._command(["set_property", "speed", r]);
  }
}

module.exports = { MpvBridge };
