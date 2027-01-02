"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const localStore = require("../store/localStore");

const SUB_CACHE_DIR = path.join(localStore.STORE_DIR, "sub-cache");

function formatSrtTimestamp(sec) {
  const clamped = Math.max(0, Number(sec) || 0);
  const totalMs = Math.round(clamped * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);

  const pad2 = (n) => (n < 10 ? `0${n}` : String(n));
  const pad3 = (n) => (n < 10 ? `00${n}` : n < 100 ? `0${n}` : String(n));
  return `${pad2(h)}:${pad2(m)}:${pad2(s)},${pad3(ms)}`;
}

/**
 * Serializes normalized cues [{ startTime, endTime, text }] into standard .srt format.
 */
function cuesToSrt(cues) {
  const sorted = (Array.isArray(cues) ? cues : [])
    .filter((c) => c && c.text && String(c.text).trim())
    .slice()
    .sort((a, b) => (Number(a.startTime) || 0) - (Number(b.startTime) || 0));

  const blocks = [];
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    const start = Math.max(0, Number(c.startTime) || 0);
    const end = Math.max(start + 0.35, Number(c.endTime) || start + 2.5);
    blocks.push(
      `${i + 1}\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}\n${String(c.text).trim()}\n`
    );
  }
  return blocks.join("\n");
}

/**
 * Fast fingerprint for huge video files (~1ms even on 20 GB MKVs):
 * hashes filename + byte size + first 64 KB + last 64 KB.
 */
function computeMediaFingerprint(filePath) {
  const stat = fs.statSync(filePath);
  const hash = crypto.createHash("sha256");
  hash.update(path.basename(filePath));
  hash.update(String(stat.size));

  const sampleSize = Math.min(65536, stat.size);
  if (sampleSize > 0) {
    const fd = fs.openSync(filePath, "r");
    try {
      const head = Buffer.allocUnsafe(sampleSize);
      fs.readSync(fd, head, 0, sampleSize, 0);
      hash.update(head);

      if (stat.size > sampleSize) {
        const tail = Buffer.allocUnsafe(sampleSize);
        fs.readSync(fd, tail, 0, sampleSize, stat.size - sampleSize);
        hash.update(tail);
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  return hash.digest("hex").slice(0, 24);
}

function getCachePathForMedia(filePath, sourceLang) {
  const fp = computeMediaFingerprint(filePath);
  const lang = String(sourceLang || "en").toLowerCase().replace(/[^a-z]/g, "");
  const suffix = !lang || lang === "en" ? "" : `_${lang}`;
  return path.join(SUB_CACHE_DIR, `${fp}${suffix}.srt`);
}

function loadCachedSrt(filePath, sourceLang) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const cachePath = getCachePathForMedia(filePath, sourceLang);
    if (!fs.existsSync(cachePath)) return null;
    const content = fs.readFileSync(cachePath, "utf8");
    if (!content.includes("-->")) return null;
    return {
      source: "cached-asr",
      filePath: cachePath,
      fileName: `${path.basename(filePath)} (cached)`,
      content,
    };
  } catch (_) {
    return null;
  }
}

function saveCachedSrt(filePath, cues, sourceLang) {
  try {
    if (!filePath || !fs.existsSync(filePath) || !Array.isArray(cues) || cues.length === 0) {
      return null;
    }
    if (!fs.existsSync(SUB_CACHE_DIR)) {
      fs.mkdirSync(SUB_CACHE_DIR, { recursive: true });
    }
    const cachePath = getCachePathForMedia(filePath, sourceLang);
    const srt = cuesToSrt(cues);
    fs.writeFileSync(cachePath, srt, "utf8");
    return cachePath;
  } catch (_) {
    return null;
  }
}

module.exports = {
  SUB_CACHE_DIR,
  formatSrtTimestamp,
  cuesToSrt,
  computeMediaFingerprint,
  getCachePathForMedia,
  loadCachedSrt,
  saveCachedSrt,
};
