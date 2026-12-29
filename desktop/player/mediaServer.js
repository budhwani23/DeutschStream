"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { getFfmpegPath } = require("./ffmpegUtil");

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

/**
 * Localhost-only HTTP media server for the Electron Desktop Media Player.
 * - `/media/<id>`: Zero-overhead HTTP 206 byte-range streaming for native MP4/WebM/MOV.
 * - `/remux/<id>?start=<sec>`: On-the-fly fragmented MP4 remux (video copy + AAC audio)
 *   via bundled `ffmpeg-static` so MKV/AVI/AC3/DTS files play seamlessly in `<video>`.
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

  _handleRequest(req, res) {
    const parsed = new URL(req.url || "/", `http://127.0.0.1:${this._port}`);
    const parts = parsed.pathname.split("/").filter(Boolean);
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
      this._serveRemuxStream(req, res, entry, startSec);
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
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }

      const chunkSize = end - start + 1;
      res.writeHead(206, {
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

  _serveRemuxStream(req, res, entry, startSec) {
    const bin = getFfmpegPath();
    const vCodec = String((entry.info && entry.info.videoCodec) || "").toLowerCase();
    const canCopyVideo = !vCodec || vCodec === "h264";

    const args = ["-v", "error"];
    if (startSec > 0) {
      args.push("-ss", startSec.toFixed(3));
    }
    args.push("-i", entry.filePath, "-map", "0:v:0?", "-map", "0:a:0?");
    if (canCopyVideo) {
      args.push("-c:v", "copy");
    } else {
      args.push("-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-pix_fmt", "yuv420p");
    }
    args.push(
      "-c:a", "aac",
      "-b:a", "192k",
      "-ac", "2",
      "-movflags", "frag_keyframe+empty_moov+default_base_moof",
      "-f", "mp4",
      "pipe:1"
    );

    res.writeHead(200, {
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

module.exports = { LocalMediaServer };
