"use strict";

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { getFfmpegPath } = require("../player/ffmpegUtil");

const SUBTITLE_EXTS = [".vtt", ".srt"];
const VIDEO_EXTS = new Set([".mkv", ".mp4", ".m4v", ".mov", ".avi", ".webm", ".ts", ".m2ts"]);

function fileUriToPath(uri) {
  if (!uri || typeof uri !== "string") return "";
  if (!uri.startsWith("file://")) return uri;
  try {
    const parsed = new URL(uri);
    let p = decodeURIComponent(parsed.pathname || "");
    // Windows file:///C:/Movies/foo.mkv -> C:\Movies\foo.mkv
    if (process.platform === "win32" && /^\/[A-Za-z]:/.test(p)) {
      p = p.slice(1).replace(/\//g, "\\");
    }
    return p;
  } catch (_) {
    return "";
  }
}

function findSiblingSubtitle(mediaPath) {
  if (!mediaPath || typeof mediaPath !== "string") return null;
  try {
    if (!fs.existsSync(mediaPath)) return null;
    const dir = path.dirname(mediaPath);
    const ext = path.extname(mediaPath);
    const base = path.basename(mediaPath, ext);
    const baseLower = base.toLowerCase();

    // Direct exact priority matches first
    const priorityCandidates = [
      `${base}.en.vtt`,
      `${base}.eng.vtt`,
      `${base}.en.srt`,
      `${base}.eng.srt`,
      `${base}.vtt`,
      `${base}.srt`,
    ];

    for (const name of priorityCandidates) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) {
        return {
          source: "sibling",
          filePath: candidate,
          fileName: path.basename(candidate),
          content: fs.readFileSync(candidate, "utf8"),
        };
      }
    }

    // Fallback: scan directory for fuzzy English subtitle match (e.g. Movie.2025.English.srt)
    const entries = fs.readdirSync(dir);
    let fallbackSub = null;
    for (const name of entries) {
      const lower = name.toLowerCase();
      const subExt = path.extname(lower);
      if (!SUBTITLE_EXTS.includes(subExt)) continue;
      if (!lower.startsWith(baseLower)) continue;

      const full = path.join(dir, name);
      if (/[._\-\s](en|eng|english)[._\-\s]/i.test(lower)) {
        return {
          source: "sibling",
          filePath: full,
          fileName: name,
          content: fs.readFileSync(full, "utf8"),
        };
      }
      if (!fallbackSub) fallbackSub = { full, name };
    }

    if (fallbackSub) {
      return {
        source: "sibling",
        filePath: fallbackSub.full,
        fileName: fallbackSub.name,
        content: fs.readFileSync(fallbackSub.full, "utf8"),
      };
    }
  } catch (_) {}
  return null;
}

function runFfmpegExtract(mediaPath, mapSpec, ffmpegBin) {
  return new Promise((resolve) => {
    const bin = ffmpegBin || getFfmpegPath();
    const args = [
      "-v", "error",
      "-i", mediaPath,
      "-map", mapSpec,
      "-f", "webvtt",
      "pipe:1",
    ];
    execFile(
      bin,
      args,
      { maxBuffer: 16 * 1024 * 1024, timeout: 15000 },
      (err, stdout) => {
        if (err || !stdout || !stdout.includes("-->")) {
          resolve(null);
          return;
        }
        resolve(stdout);
      }
    );
  });
}

async function extractEmbeddedSubtitle(mediaPath, options) {
  const opts = options || {};
  if (!mediaPath || !fs.existsSync(mediaPath)) return null;
  const ext = path.extname(mediaPath).toLowerCase();
  if (!VIDEO_EXTS.has(ext)) return null;

  // Prefer English-tagged subtitle track, fall back to first subtitle stream
  const content =
    (await runFfmpegExtract(mediaPath, "0:s:m:language:eng", opts.ffmpegBin)) ||
    (await runFfmpegExtract(mediaPath, "0:s:m:language:en", opts.ffmpegBin)) ||
    (await runFfmpegExtract(mediaPath, "0:s:0", opts.ffmpegBin));

  if (!content) return null;

  return {
    source: "embedded-ffmpeg",
    filePath: mediaPath,
    fileName: `${path.basename(mediaPath)} (embedded)`,
    content,
  };
}

class AutoSubtitleExtractor {
  constructor(options) {
    this.options = options || {};
    this._cache = new Map();
    this._inFlight = new Map();
  }

  async resolveForMedia(rawPathOrUri) {
    const mediaPath = fileUriToPath(rawPathOrUri);
    if (!mediaPath) return null;

    if (this._cache.has(mediaPath)) {
      return this._cache.get(mediaPath);
    }
    if (this._inFlight.has(mediaPath)) {
      return this._inFlight.get(mediaPath);
    }

    const work = (async () => {
      // 1. Direct subtitle file
      const ext = path.extname(mediaPath).toLowerCase();
      if (SUBTITLE_EXTS.includes(ext) && fs.existsSync(mediaPath)) {
        const direct = {
          source: "direct",
          filePath: mediaPath,
          fileName: path.basename(mediaPath),
          content: fs.readFileSync(mediaPath, "utf8"),
        };
        this._cache.set(mediaPath, direct);
        return direct;
      }

      // 2. Matching sibling .srt / .vtt in the same folder
      const sibling = findSiblingSubtitle(mediaPath);
      if (sibling) {
        this._cache.set(mediaPath, sibling);
        return sibling;
      }

      // 3. Embedded subtitle track via ffmpeg (.mkv / .mp4)
      const embedded = await extractEmbeddedSubtitle(mediaPath, this.options);
      this._cache.set(mediaPath, embedded || null);
      return embedded;
    })();

    this._inFlight.set(mediaPath, work);
    try {
      return await work;
    } finally {
      this._inFlight.delete(mediaPath);
    }
  }

  clearCache() {
    this._cache.clear();
  }
}

module.exports = {
  AutoSubtitleExtractor,
  findSiblingSubtitle,
  extractEmbeddedSubtitle,
  fileUriToPath,
};
