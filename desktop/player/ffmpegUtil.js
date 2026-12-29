"use strict";

const fs = require("fs");
const path = require("path");
const { execFile, spawn } = require("child_process");

let cachedFfmpegPath = null;

function getFfmpegPath() {
  if (cachedFfmpegPath) return cachedFfmpegPath;
  try {
    let bin = require("ffmpeg-static");
    if (bin) {
      // Handle Electron ASAR packaging cleanly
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

/**
 * Probes duration, video/audio codecs, and subtitle streams using `ffmpeg -i`.
 * Avoids requiring a separate ffprobe binary.
 */
function probeMediaInfo(filePath) {
  return new Promise((resolve) => {
    const ext = path.extname(String(filePath || "")).toLowerCase();
    const fallback = {
      filePath,
      ext,
      duration: 0,
      videoCodec: "",
      audioCodec: "",
      hasSubtitles: false,
      needsRemux: ext === ".mkv" || ext === ".avi" || ext === ".ts" || ext === ".m2ts",
    };

    if (!filePath || !fs.existsSync(filePath)) {
      return resolve(fallback);
    }

    const bin = getFfmpegPath();
    execFile(bin, ["-hide_banner", "-i", filePath], { timeout: 10000, maxBuffer: 4 * 1024 * 1024 }, (_err, _stdout, stderr) => {
      const text = String(stderr || "");

      let duration = 0;
      const durMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (durMatch) {
        duration =
          Number(durMatch[1]) * 3600 +
          Number(durMatch[2]) * 60 +
          Number(durMatch[3]);
      }

      const vMatch = text.match(/Stream\s+#\d+:\d+[^:]*:\s*Video:\s*([a-zA-Z0-9_]+)/);
      const aMatch = text.match(/Stream\s+#\d+:\d+[^:]*:\s*Audio:\s*([a-zA-Z0-9_]+)/);
      const videoCodec = vMatch ? vMatch[1].toLowerCase() : "";
      const audioCodec = aMatch ? aMatch[1].toLowerCase() : "";
      const hasSubtitles = /Stream\s+#\d+:\d+[^:]*:\s*Subtitle:/i.test(text);

      // Chromium natively plays mp4/m4v/webm/mov with h264/vp8/vp9/av1 + aac/opus/mp3/vorbis/flac
      const nativeContainer = ext === ".mp4" || ext === ".m4v" || ext === ".webm" || ext === ".mov";
      const nativeVideo = !videoCodec || /^(h264|vp8|vp9|av1|theora)$/.test(videoCodec);
      const nativeAudio = !audioCodec || /^(aac|opus|mp3|vorbis|flac|pcm_.*)$/.test(audioCodec);
      const needsRemux = !(nativeContainer && nativeVideo && nativeAudio);

      resolve({
        filePath,
        ext,
        duration,
        videoCodec,
        audioCodec,
        hasSubtitles,
        needsRemux,
      });
    });
  });
}

/**
 * Extracts a [startSec, startSec + durationSec] slice of 16kHz mono Float32 PCM
 * directly from a local video file at disk speed (~500x real-time!).
 */
function extractAudioChunkPcm16k(filePath, startSec, durationSec, abortSignal) {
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

    const args = [
      "-v", "error",
      "-ss", start.toFixed(3),
      "-t", dur.toFixed(3),
      "-i", filePath,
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
      // Copy into an aligned ArrayBuffer so Float32Array never hits offset/alignment errors
      const ab = new ArrayBuffer(alignedBytes);
      new Uint8Array(ab).set(merged.subarray(0, alignedBytes));
      resolve(new Float32Array(ab));
    });
  });
}

module.exports = {
  getFfmpegPath,
  probeMediaInfo,
  extractAudioChunkPcm16k,
};
