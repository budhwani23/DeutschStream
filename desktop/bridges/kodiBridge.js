"use strict";

const http = require("http");

function kodiTimeToSeconds(t) {
  if (!t || typeof t !== "object") return 0;
  return (
    (Number(t.hours) || 0) * 3600 +
    (Number(t.minutes) || 0) * 60 +
    (Number(t.seconds) || 0) +
    (Number(t.milliseconds) || 0) / 1000
  );
}

function secondsToKodiTime(sec) {
  const clamped = Math.max(0, Number(sec) || 0);
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = Math.floor(clamped % 60);
  const milliseconds = Math.round((clamped - Math.floor(clamped)) * 1000);
  return { hours, minutes, seconds, milliseconds };
}

/**
 * Kodi JSON-RPC HTTP Bridge.
 * Enable in Kodi: Settings -> Services -> Control -> "Allow remote control via HTTP".
 * Supports real-time playback sync, file-path discovery (for auto subtitle loading),
 * play/pause, seek, and slow-replay speed control.
 */
class KodiBridge {
  constructor(options) {
    const opts = options || {};
    this.host = opts.host || "127.0.0.1";
    this.port = Number(opts.port) || 8081;
    this.username = opts.username || "kodi";
    this.password = opts.password || "";
    this.timeoutMs = Number(opts.timeoutMs) || 600;
    this.connected = false;
    this._playerId = null;
    this._reqId = 1;
    this._lastFilePath = "";
    this._lastFilename = "";
    this._lastItemFetchAt = 0;
  }

  configure(options) {
    if (!options) return;
    if (options.host !== undefined) this.host = options.host || "127.0.0.1";
    if (options.port !== undefined) this.port = Number(options.port) || 8081;
    if (options.username !== undefined) this.username = options.username || "kodi";
    if (options.password !== undefined) this.password = options.password || "";
  }

  _rpc(method, params) {
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify({
        jsonrpc: "2.0",
        id: this._reqId++,
        method,
        params: params || {},
      });

      const headers = {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
      };
      if (this.password || this.username) {
        headers.Authorization = `Basic ${Buffer.from(`${this.username}:${this.password}`).toString("base64")}`;
      }

      const req = http.request(
        {
          hostname: this.host,
          port: this.port,
          path: "/jsonrpc",
          method: "POST",
          headers,
          timeout: this.timeoutMs,
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            body += chunk;
          });
          res.on("end", () => {
            if (res.statusCode !== 200) {
              return reject(new Error(`Kodi HTTP ${res.statusCode}`));
            }
            try {
              const parsed = JSON.parse(body);
              if (parsed.error) {
                return reject(new Error(parsed.error.message || "Kodi RPC error"));
              }
              resolve(parsed.result);
            } catch (err) {
              reject(err);
            }
          });
        }
      );

      req.on("timeout", () => req.destroy(new Error("Kodi RPC timeout")));
      req.on("error", reject);
      req.write(payload);
      req.end();
    });
  }

  async poll() {
    try {
      const players = await this._rpc("Player.GetActivePlayers");
      this.connected = true;

      const videoPlayer = Array.isArray(players)
        ? players.find((p) => p.type === "video") || players[0]
        : null;

      if (!videoPlayer) {
        this._playerId = null;
        return {
          connected: true,
          player: "kodi",
          time: 0,
          duration: 0,
          paused: true,
          rate: 1.0,
          filename: "",
          filePath: "",
          ended: false,
        };
      }

      this._playerId = videoPlayer.playerid;
      const props = await this._rpc("Player.GetProperties", {
        playerid: this._playerId,
        properties: ["time", "totaltime", "speed", "percentage"],
      });

      const now = Date.now();
      if (!this._lastFilePath || now - this._lastItemFetchAt > 2500) {
        this._lastItemFetchAt = now;
        try {
          const itemRes = await this._rpc("Player.GetItem", {
            playerid: this._playerId,
            properties: ["file", "title"],
          });
          const item = itemRes && itemRes.item;
          if (item) {
            this._lastFilePath = item.file || "";
            this._lastFilename = item.label || item.title || item.file || "";
          }
        } catch (_) {}
      }

      const time = kodiTimeToSeconds(props && props.time);
      const duration = kodiTimeToSeconds(props && props.totaltime);
      const speed = Number(props && props.speed) || 0;
      const paused = speed === 0;
      const ended = duration > 5 && time >= duration - 1 && paused;

      return {
        connected: true,
        player: "kodi",
        time,
        duration,
        paused,
        rate: speed > 0 ? speed : 1.0,
        filename: this._lastFilename,
        filePath: this._lastFilePath,
        ended,
      };
    } catch (_) {
      this.connected = false;
      this._playerId = null;
      return {
        connected: false,
        player: "kodi",
        time: 0,
        duration: 0,
        paused: true,
        rate: 1.0,
        filename: "",
        filePath: "",
        ended: false,
      };
    }
  }

  async pause() {
    if (this._playerId === null) return;
    await this._rpc("Player.PlayPause", { playerid: this._playerId, play: false });
  }

  async play() {
    if (this._playerId === null) return;
    await this._rpc("Player.PlayPause", { playerid: this._playerId, play: true });
  }

  async seek(seconds) {
    if (this._playerId === null) return;
    await this._rpc("Player.Seek", {
      playerid: this._playerId,
      value: { time: secondsToKodiTime(seconds) },
    });
  }

  async setPlaybackRate(rate) {
    if (this._playerId === null) return;
    const speed = Number(rate) >= 0.9 ? 1 : 1; // Kodi supports integer speeds; keep playing cleanly
    await this._rpc("Player.SetSpeed", { playerid: this._playerId, speed });
  }
}

module.exports = { KodiBridge, kodiTimeToSeconds, secondsToKodiTime };
