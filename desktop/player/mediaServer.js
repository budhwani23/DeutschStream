"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { getFfmpegPath, hasNvencEncoder } = require("./ffmpegUtil");

const MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

// Video codecs that Electron/Chromium decodes natively in fragmented MP4 (0% CPU video copy!)
const PASSTHROUGH_VIDEO_CODECS = new Set(["h264", "hevc", "h265", "vp9", "av1"]);

// CORS headers required for `<video crossorigin="anonymous">` from file:// renderer
// (enables Web Audio API 200% boost + 5-band EQ and `<canvas>` PNG snapshots).
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Range",
  "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
};

/**
 * Localhost-only HTTP media server for DeutschStream VLC-Pro Player.
 * - `/media/<id>`: Zero-overhead HTTP 206 byte-range streaming for native MP4/WebM/MOV.
 * - `/remux/<id>?start=<sec>&audio=<idx>`: On-the-fly fragmented MP4 remux with zero-CPU
 *   H.264 / 4K HEVC (hvc1) / VP9 / AV1 video passthrough, selectable audio track, and
 *   NVENC hardware fallback for exotic legacy codecs.
 * - `/net?url=<encoded>`: Proxies & remuxes HLS (.m3u8) / RTSP / HTTP network streams cleanly!
 */
class LocalMediaServer {
  constructor() {
    this._server = null;
    this._port = 0;
    this._files = new Map(); // id -> { filePath, info }
    this._activeProcs = new Set();
  }

  async start() {
    if (this._server) return this._port;

    this._server = http.createServer((req, res) => {
      this._handleRequest(req, res);
    });

    await new Promise((resolve, reject) => {
      this._server.once("error", reject);
      this._server.listen(0, "127.0.0.1", () => {
        this._port = this._server.address().port;
        resolve();
      });
    });

    return this._port;
  }

  registerMedia(filePath, info) {
    const id = crypto.createHash("sha1").update(String(filePath)).digest("hex").slice(0, 16);
    this._files.set(id, { filePath, info: info || {} });
    const base = `http://127.0.0.1:${this._port}`;
    return {
      id,
      directUrl: `${base}/media/${id}`,
      remuxBaseUrl: `${base}/remux/${id}`,
    };
  }

  getNetworkProxyUrl(rawUrl) {
    return `http://127.0.0.1:${this._port}/net?url=${encodeURIComponent(String(rawUrl || ""))}`;
  }

  _handleRequest(req, res) {
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    const parsed = new URL(req.url || "/", `http://127.0.0.1:${this._port}`);
    const parts = parsed.pathname.split("/").filter(Boolean);

    if (parts.length === 1 && parts[0] === "net") {
      const targetUrl = parsed.searchParams.get("url") || "";
      if (!/^(https?|rtsp|rtmp):\/\//i.test(targetUrl)) {
        res.writeHead(400);
        res.end("Invalid network stream URL");
        return;
      }
      this._serveNetworkRemux(req, res, targetUrl);
      return;
    }

    if (parts.length !== 2) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const [route, id] = parts;
    const entry = this._files.get(id);
    if (!entry || !fs.existsSync(entry.filePath)) {
      res.writeHead(404);
      res.end("Media not found");
      return;
    }

    if (route === "media") {
      this._serveRangeFile(req, res, entry.filePath);
    } else if (route === "remux") {
      const startSec = Math.max(0, Number(parsed.searchParams.get("start")) || 0);
      const audioIdx = Math.max(0, Number(parsed.searchParams.get("audio")) || 0);
      this._serveRemuxStream(req, res, entry, startSec, audioIdx);
    } else {
      res.writeHead(404);
      res.end("Unknown route");
    }
  }

  _serveRangeFile(req, res, filePath) {
    const stat = fs.statSync(filePath);
    const total = stat.size;
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_BY_EXT[ext] || "application/octet-stream";
    const range = req.headers.range;

    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      const start = match && match[1] ? Number(match[1]) : 0;
      const end = match && match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
      if (start >= total || start > end) {
        res.writeHead(416, { ...CORS_HEADERS, "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }

      const chunkSize = end - start + 1;
      res.writeHead(206, {
        ...CORS_HEADERS,
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunkSize,
        "Content-Type": contentType,
        "Cache-Control": "no-store",
      });
      const stream = fs.createReadStream(filePath, { start, end });
      stream.on("error", () => {
        try {
          res.end();
        } catch (_) {}
      });
      stream.pipe(res);
    } else {
      res.writeHead(200, {
        ...CORS_HEADERS,
        "Content-Length": total,
        "Accept-Ranges": "bytes",
        "Content-Type": contentType,
        "Cache-Control": "no-store",
      });
      const stream = fs.createReadStream(filePath);
      stream.on("error", () => {
        try {
          res.end();
        } catch (_) {}
      });
      stream.pipe(res);
    }
  }

  async _serveRemuxStream(req, res, entry, startSec, audioIdx) {
    const bin = getFfmpegPath();
    const vCodec = String((entry.info && entry.info.videoCodec) || "").toLowerCase();
    const canCopyVideo = !vCodec || PASSTHROUGH_VIDEO_CODECS.has(vCodec);
    const isHevc = vCodec === "hevc" || vCodec === "h265";

    const args = ["-v", "error"];
    if (startSec > 0) {
      args.push("-ss", startSec.toFixed(3));
    }
    args.push("-i", entry.filePath, "-map", "0:v:0?", "-map", `0:a:${audioIdx}?`);

    if (canCopyVideo) {
      args.push("-c:v", "copy");
      // Tag HEVC as hvc1 so Chromium/macOS/Windows hardware decoders play 4K HEVC MKVs at 0% CPU!
      if (isHevc) {
        args.push("-tag:v", "hvc1");
      }
    } else {
      const useNvenc = await hasNvencEncoder();
      if (useNvenc) {
        args.push("-c:v", "h264_nvenc", "-preset", "p1", "-cq", "23", "-pix_fmt", "yuv420p");
      } else {
        args.push("-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-pix_fmt", "yuv420p");
      }
    }

    args.push(
      "-c:a", "aac",
      "-b:a", "192k",
      "-ac", "2",
      "-movflags", "frag_keyframe+empty_moov+default_base_moof",
      "-f", "mp4",
      "pipe:1"
    );

    this._pipeFfmpegToResponse(req, res, bin, args);
  }

  _serveNetworkRemux(req, res, targetUrl) {
    const bin = getFfmpegPath();
    const args = [
      "-v", "error",
      "-reconnect", "1",
      "-reconnect_streamed", "1",
      "-reconnect_delay_max", "3",
      "-i", targetUrl,
      "-map", "0:v:0?",
      "-map", "0:a:0?",
      "-c:v", "copy",
      "-c:a", "aac",
      "-b:a", "192k",
      "-ac", "2",
      "-movflags", "frag_keyframe+empty_moov+default_base_moof",
      "-f", "mp4",
      "pipe:1",
    ];
    this._pipeFfmpegToResponse(req, res, bin, args);
  }

  _pipeFfmpegToResponse(req, res, bin, args) {
    res.writeHead(200, {
      ...CORS_HEADERS,
      "Content-Type": "video/mp4",
      "Cache-Control": "no-store",
    });

    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    this._activeProcs.add(child);

    const cleanup = () => {
      this._activeProcs.delete(child);
      if (!child.killed) {
        try {
          child.kill("SIGKILL");
        } catch (_) {}
      }
    };

    req.on("close", cleanup);
    res.on("close", cleanup);
    child.on("close", () => {
      this._activeProcs.delete(child);
      try {
        res.end();
      } catch (_) {}
    });
    child.on("error", () => {
      cleanup();
      try {
        res.end();
      } catch (_) {}
    });

    child.stdout.pipe(res);
  }

  stop() {
    for (const proc of this._activeProcs) {
      try {
        proc.kill("SIGKILL");
      } catch (_) {}
    }
    this._activeProcs.clear();
    if (this._server) {
      try {
        this._server.close();
      } catch (_) {}
      this._server = null;
      this._port = 0;
    }
  }
}

module.exports = { LocalMediaServer, PASSTHROUGH_VIDEO_CODECS };
