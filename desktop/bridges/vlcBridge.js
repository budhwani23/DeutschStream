"use strict";

const http = require("http");

class VlcBridge {
  constructor(options) {
    const opts = options || {};
    this.host = opts.host || "127.0.0.1";
    this.port = Number(opts.port) || 8080;
    this.password = opts.password || "deutschstream";
    this.connected = false;
    this.lastTime = 0;
    this.lastDuration = 0;
    this.wasPlaying = false;
    this.lastFilename = "";
    this.lastFilePath = "";
  }

  configure(opts) {
    if (!opts) return;
    if (opts.host) this.host = opts.host;
    if (opts.port) this.port = Number(opts.port);
    if (opts.password !== undefined) this.password = String(opts.password);
  }

  _requestPath(reqPath) {
    return new Promise((resolve, reject) => {
      const auth = Buffer.from(`:${this.password}`).toString("base64");
      const req = http.request(
        {
          hostname: this.host,
          port: this.port,
          path: reqPath,
          method: "GET",
          headers: {
            Authorization: `Basic ${auth}`,
          },
          timeout: 700,
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            body += chunk;
          });
          res.on("end", () => {
            if (res.statusCode !== 200) {
              return reject(new Error(`VLC HTTP ${res.statusCode}`));
            }
            try {
              resolve(JSON.parse(body));
            } catch (err) {
              reject(err);
            }
          });
        }
      );

      req.on("timeout", () => {
        req.destroy(new Error("VLC timeout"));
      });
      req.on("error", reject);
      req.end();
    });
  }

  _request(query) {
    return this._requestPath(`/requests/status.json${query ? "?" + query : ""}`);
  }

  _findCurrentUri(node) {
    if (!node || typeof node !== "object") return "";
    if (node.current === "current" && node.uri) {
      return node.uri;
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        const found = this._findCurrentUri(child);
        if (found) return found;
      }
    }
    return "";
  }

  async _resolveCurrentFileUri() {
    try {
      const playlist = await this._requestPath("/requests/playlist.json");
      return this._findCurrentUri(playlist);
    } catch (_) {
      return "";
    }
  }

  async poll() {
    try {
      const status = await this._request("");
      this.connected = true;

      const time = Number(status.time) || 0;
      const duration = Number(status.length) || 0;
      const stateStr = String(status.state || "stopped").toLowerCase();
      const rate = Number(status.rate) || 1.0;

      const meta =
        status.information &&
        status.information.category &&
        status.information.category.meta;
      const filename = (meta && (meta.filename || meta.title)) || "";

      if (filename && filename !== this.lastFilename) {
        this.lastFilename = filename;
        this.lastFilePath = await this._resolveCurrentFileUri();
      } else if (!filename) {
        this.lastFilename = "";
        this.lastFilePath = "";
      }

      const isPlaying = stateStr === "playing";
      const ended =
        stateStr === "stopped" &&
        this.wasPlaying &&
        this.lastDuration > 5 &&
        this.lastTime >= this.lastDuration - 3;

      this.lastTime = time;
      if (duration > 0) this.lastDuration = duration;
      if (isPlaying) this.wasPlaying = true;
      if (ended) this.wasPlaying = false;

      return {
        connected: true,
        player: "vlc",
        time,
        duration,
        paused: !isPlaying,
        ended,
        rate,
        filename,
        filePath: this.lastFilePath,
        liveCue: null,
      };
    } catch (_) {
      this.connected = false;
      return {
        connected: false,
        player: "vlc",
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
    await this._request("command=pl_forcepause");
  }

  async play() {
    await this._request("command=pl_forceresume");
  }

  async seek(seconds) {
    const target = Math.max(0, Math.floor(Number(seconds) || 0));
    await this._request(`command=seek&val=${target}`);
  }

  async setPlaybackRate(rate) {
    const r = Math.min(2.0, Math.max(0.5, Number(rate) || 1.0));
    await this._request(`command=rate&val=${r.toFixed(2)}`);
  }
}

module.exports = { VlcBridge };
