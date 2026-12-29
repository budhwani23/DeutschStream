"use strict";

const fs = require("fs");
const path = require("path");
const { execFile, spawn } = require("child_process");

let cachedFfmpegPath = null;
let cachedNvencAvailable = null;

const BITMAP_SUB_CODECS = new Set([
  "hdmv_pgs_subtitle",
  "pgssub",
  "dvd_subtitle",
  "dvdsub",
  "dvb_subtitle",
  "dvbsub",
  "xsub",
]);

function getFfmpegPath() {
  if (cachedFfmpegPath) return cachedFfmpegPath;
  try {
    let bin = require("ffmpeg-static");
    if (bin) {
      bin = bin.replace("app.asar", "app.asar.unpacked");
      if (fs.existsSync(bin)) {
        cachedFfmpegPath = bin;
        return cachedFfmpegPath;
      }
    }
  } catch (_) {}
  cachedFfmpegPath = "ffmpeg";
  return cachedFfmpegPath;
}

function hasNvencEncoder() {
  if (cachedNvencAvailable !== null) return Promise.resolve(cachedNvencAvailable);
  return new Promise((resolve) => {
    execFile(getFfmpegPath(), ["-hide_banner", "-encoders"], { timeout: 5000 }, (_err, stdout) => {
      cachedNvencAvailable = /\bh264_nvenc\b/.test(String(stdout || ""));
      resolve(cachedNvencAvailable);
    });
  });
}

/**
 * Parses `ffmpeg -i` stderr into rich VLC-grade media metadata:
 * - duration, videoCodec, audioCodec
 * - audioTracks: [{ index, streamSpec, codec, language, title, channels }]
 * - subtitleTracks: [{ index, streamSpec, codec, language, title, isBitmap }]
 * - chapters: [{ index, startTime, endTime, title }]
 */
function parseFfmpegProbeOutput(stderrText, filePath) {
  const text = String(stderrText || "");
  const ext = path.extname(String(filePath || "")).toLowerCase();

  let duration = 0;
  const durMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durMatch) {
    duration =
      Number(durMatch[1]) * 3600 +
      Number(durMatch[2]) * 60 +
      Number(durMatch[3]);
  }

  const lines = text.split(/\r?\n/);
  let videoCodec = "";
  const audioTracks = [];
  const subtitleTracks = [];
  const chapters = [];

  let activeKind = ""; // "audio" | "subtitle" | "chapter" | ""
  let activeObj = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    // Chapter #0:0: start 0.000000, end 120.500000
    const chMatch = line.match(/^Chapter\s+#\d+:(\d+):\s*start\s+([\d.]+),\s*end\s+([\d.]+)/i);
    if (chMatch) {
      activeObj = {
        index: chapters.length,
        startTime: Number(chMatch[2]) || 0,
        endTime: Number(chMatch[3]) || 0,
        title: `Chapter ${chapters.length + 1}`,
      };
      chapters.push(activeObj);
      activeKind = "chapter";
      continue;
    }

    // Stream #0:1(eng): Audio: aac (LC), 48000 Hz, stereo, fltp
    const streamMatch = line.match(
      /^Stream\s+#\d+:(\d+)(?:\[[^\]]*\])?(?:\(([^)]+)\))?:\s*(Video|Audio|Subtitle):\s*([a-zA-Z0-9_]+)(.*)/i
    );
    if (streamMatch) {
      const lang = (streamMatch[2] || "").trim().toLowerCase();
      const kind = streamMatch[3].toLowerCase();
      const codec = streamMatch[4].toLowerCase();
      const rest = streamMatch[5] || "";

      if (kind === "video") {
        if (!videoCodec) videoCodec = codec;
        activeKind = "";
        activeObj = null;
      } else if (kind === "audio") {
        const idx = audioTracks.length;
        const ch =
          /\b7\.1\b/.test(rest)
            ? "7.1"
            : /\b5\.1\b/.test(rest)
            ? "5.1"
            : /\bstereo\b/i.test(rest)
            ? "Stereo"
            : /\bmono\b/i.test(rest)
            ? "Mono"
            : "";
        activeObj = {
          index: idx,
          streamSpec: `0:a:${idx}`,
          codec,
          language: lang || "und",
          title: "",
          channels: ch,
        };
        audioTracks.push(activeObj);
        activeKind = "audio";
      } else if (kind === "subtitle") {
        const idx = subtitleTracks.length;
        const isBitmap = BITMAP_SUB_CODECS.has(codec);
        activeObj = {
          index: idx,
          streamSpec: `0:s:${idx}`,
          codec,
          language: lang || "und",
          title: "",
          isBitmap,
        };
        subtitleTracks.push(activeObj);
        activeKind = "subtitle";
      }
      continue;
    }

    // Metadata title line belonging to active chapter/audio/subtitle
    if (activeObj && activeKind) {
      const titleMatch = line.match(/^title\s*:\s*(.+)$/i);
      if (titleMatch) {
        activeObj.title = titleMatch[1].trim();
        continue;
      }
      if (/^(Input|Output|Stream|Chapter|At least)/i.test(line)) {
        activeKind = "";
        activeObj = null;
      }
    }
  }

  const audioCodec = audioTracks[0] ? audioTracks[0].codec : "";
  const hasSubtitles = subtitleTracks.length > 0;
  const hasTextSubtitles = subtitleTracks.some((s) => !s.isBitmap);

  const nativeContainer = ext === ".mp4" || ext === ".m4v" || ext === ".webm" || ext === ".mov";
  const nativeVideo = !videoCodec || /^(h264|hevc|h265|vp8|vp9|av1|theora)$/.test(videoCodec);
  const nativeAudio = !audioCodec || /^(aac|opus|mp3|vorbis|flac|pcm_.*)$/.test(audioCodec);
  const needsRemux = !(nativeContainer && nativeVideo && nativeAudio);

  return {
    filePath,
    ext,
    duration,
    videoCodec,
    audioCodec,
    audioTracks,
    subtitleTracks,
    chapters,
    hasSubtitles,
    hasTextSubtitles,
    needsRemux,
  };
}

function probeMediaInfo(filePath) {
  return new Promise((resolve) => {
    const ext = path.extname(String(filePath || "")).toLowerCase();
    const fallback = {
      filePath,
      ext,
      duration: 0,
      videoCodec: "",
      audioCodec: "",
      audioTracks: [],
      subtitleTracks: [],
      chapters: [],
      hasSubtitles: false,
      hasTextSubtitles: false,
      needsRemux: ext === ".mkv" || ext === ".avi" || ext === ".ts" || ext === ".m2ts",
    };

    if (!filePath || !fs.existsSync(filePath)) {
      return resolve(fallback);
    }

    const bin = getFfmpegPath();
    execFile(
      bin,
      ["-hide_banner", "-i", filePath],
      { timeout: 10000, maxBuffer: 4 * 1024 * 1024 },
      (_err, _stdout, stderr) => {
        resolve(parseFfmpegProbeOutput(stderr, filePath));
      }
    );
  });
}

function extractSubtitleTrackByIndex(filePath, subIndex) {
  return new Promise((resolve) => {
    if (!filePath || !fs.existsSync(filePath)) return resolve(null);
    const idx = Math.max(0, Number(subIndex) || 0);
    const bin = getFfmpegPath();
    execFile(
      bin,
      ["-v", "error", "-i", filePath, "-map", `0:s:${idx}`, "-f", "webvtt", "pipe:1"],
      { maxBuffer: 16 * 1024 * 1024, timeout: 15000 },
      (err, stdout) => {
        if (err || !stdout || !stdout.includes("-->")) {
          return resolve(null);
        }
        resolve(stdout);
      }
    );
  });
}

/**
 * Extracts a [startSec, startSec + durationSec] slice of 16kHz mono Float32 PCM
 * from a specific audio track (default 0) directly from disk at ~500x real-time.
 */
function extractAudioChunkPcm16k(filePath, startSec, durationSec, abortSignal, audioTrackIndex) {
  return new Promise((resolve, reject) => {
    if (!filePath || !fs.existsSync(filePath)) {
      return reject(new Error("Media file does not exist"));
    }
    if (abortSignal && abortSignal.aborted) {
      return resolve(new Float32Array(0));
    }

    const bin = getFfmpegPath();
    const start = Math.max(0, Number(startSec) || 0);
    const dur = Math.max(0.5, Number(durationSec) || 30);
    const audioIdx = Math.max(0, Number(audioTrackIndex) || 0);

    const args = [
      "-v", "error",
      "-ss", start.toFixed(3),
      "-t", dur.toFixed(3),
      "-i", filePath,
      "-map", `0:a:${audioIdx}?`,
      "-vn",
      "-sn",
      "-dn",
      "-ac", "1",
      "-ar", "16000",
      "-f", "f32le",
      "pipe:1",
    ];

    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let totalBytes = 0;
    let errText = "";
    let settled = false;

    const onAbort = () => {
      try {
        child.kill("SIGKILL");
      } catch (_) {}
      if (!settled) {
        settled = true;
        resolve(new Float32Array(0));
      }
    };

    if (abortSignal) {
      abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout.on("data", (buf) => {
      chunks.push(buf);
      totalBytes += buf.length;
    });

    child.stderr.on("data", (buf) => {
      errText += buf.toString("utf8");
    });

    child.on("error", (err) => {
      if (abortSignal) abortSignal.removeEventListener("abort", onAbort);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    child.on("close", (code) => {
      if (abortSignal) abortSignal.removeEventListener("abort", onAbort);
      if (settled) return;
      settled = true;

      if (code !== 0 && totalBytes === 0) {
        return reject(new Error(errText.trim() || `ffmpeg audio extract exited with code ${code}`));
      }

      const alignedBytes = totalBytes - (totalBytes % 4);
      if (alignedBytes <= 0) {
        return resolve(new Float32Array(0));
      }
      const merged = Buffer.concat(chunks, totalBytes);
      const ab = new ArrayBuffer(alignedBytes);
      new Uint8Array(ab).set(merged.subarray(0, alignedBytes));
      resolve(new Float32Array(ab));
    });
  });
}

module.exports = {
  getFfmpegPath,
  hasNvencEncoder,
  parseFfmpegProbeOutput,
  probeMediaInfo,
  extractSubtitleTrackByIndex,
  extractAudioChunkPcm16k,
};
