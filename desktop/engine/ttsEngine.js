"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");
const localStore = require("../store/localStore");

const TTS_CACHE_DIR = path.join(localStore.STORE_DIR, "tts-cache");
const PIPER_DE_DIR = path.join(localStore.STORE_DIR, "models", "vits-piper-de_DE-thorsten-medium");
const DEFAULT_LOCALE = "de-DE";

const inFlight = new Map();
let cachedPiperTts = null;

function normalizeText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

function getCacheKey(text, locale = DEFAULT_LOCALE) {
  return crypto
    .createHash("sha1")
    .update(`${String(locale || DEFAULT_LOCALE).toLowerCase()}|${normalizeText(text).toLowerCase()}`)
    .digest("hex")
    .slice(0, 24);
}

/**
 * Validates that a downloaded buffer is genuine MPEG audio (ID3 tag or MP3 frame sync 0xFFE0)
 * so HTML error pages / captive portals are never cached or played.
 */
function isValidMp3Buffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 256) return false;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true;
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true;
  return false;
}

function ensureCacheDir() {
  if (!fs.existsSync(TTS_CACHE_DIR)) {
    fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
  }
}

function readCachedAudio(key) {
  try {
    const mp3Path = path.join(TTS_CACHE_DIR, `${key}.mp3`);
    if (fs.existsSync(mp3Path)) {
      const buf = fs.readFileSync(mp3Path);
      if (isValidMp3Buffer(buf)) {
        return {
          ok: true,
          mimeType: "audio/mpeg",
          base64: buf.toString("base64"),
          cached: true,
          engine: "cache",
        };
      }
    }
    const wavPath = path.join(TTS_CACHE_DIR, `${key}.wav`);
    if (fs.existsSync(wavPath)) {
      const buf = fs.readFileSync(wavPath);
      if (buf.length > 44 && buf.subarray(0, 4).toString("ascii") === "RIFF") {
        return {
          ok: true,
          mimeType: "audio/wav",
          base64: buf.toString("base64"),
          cached: true,
          engine: "cache",
        };
      }
    }
  } catch (_) {}
  return null;
}

function writeCacheAtomic(filePath, buf) {
  try {
    ensureCacheDir();
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, filePath);
  } catch (_) {}
}

/**
 * Fetches authentic native neural pronunciation MP3 for any target locale
 * (de-DE, es-ES, it-IT, fr-FR, ar-SA, ur-PK, hi-IN, etc.).
 */
function fetchGoogleTtsMp3(text, locale = DEFAULT_LOCALE, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const url =
      `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob` +
      `&tl=${encodeURIComponent(locale)}&q=${encodeURIComponent(text)}`;

    const req = https.get(
      url,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Accept: "audio/mpeg, audio/*;q=0.9, */*;q=0.5",
        },
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`TTS (${locale}) HTTP ${res.statusCode}`));
        }
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          chunks.push(chunk);
          total += chunk.length;
          if (total > 2 * 1024 * 1024) {
            req.destroy();
            reject(new Error("TTS response exceeded 2MB"));
          }
        });
        res.on("end", () => {
          const buf = Buffer.concat(chunks, total);
          if (!isValidMp3Buffer(buf)) {
            return reject(new Error(`Invalid MP3 audio payload for ${locale}`));
          }
          resolve(buf);
        });
      }
    );

    req.on("timeout", () => {
      req.destroy();
      reject(new Error(`TTS (${locale}) request timed out`));
    });
    req.on("error", reject);
  });
}

function encodeWavPcm16(samples, sampleRate) {
  const numSamples = samples.length;
  const buf = Buffer.alloc(44 + numSamples * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + numSamples * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(numSamples * 2, 40);
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
}

function synthesizeOfflinePiperGerman(text) {
  try {
    const modelPath = path.join(PIPER_DE_DIR, "de_DE-thorsten-medium.onnx");
    const tokensPath = path.join(PIPER_DE_DIR, "tokens.txt");
    const dataDir = path.join(PIPER_DE_DIR, "espeak-ng-data");
    if (!fs.existsSync(modelPath) || !fs.existsSync(tokensPath)) return null;

    if (!cachedPiperTts) {
      const sherpa = require("sherpa-onnx-node");
      cachedPiperTts = new sherpa.OfflineTts({
        model: {
          vits: {
            model: modelPath,
            tokens: tokensPath,
            dataDir: fs.existsSync(dataDir) ? dataDir : "",
          },
          numThreads: 2,
          debug: 0,
          provider: "cpu",
        },
      });
    }
    const audio = cachedPiperTts.generate({ text, sid: 0, speed: 0.95 });
    if (!audio || !audio.samples || audio.samples.length === 0) return null;
    return encodeWavPcm16(audio.samples, audio.sampleRate || 22050);
  } catch (_) {
    return null;
  }
}

/**
 * Resolves authentic pronunciation audio for ANY target locale (`de-DE`, `es-ES`, `it-IT`, ...):
 *   1. 0 ms permanent disk cache (~/.deutschstream/tts-cache/)
 *   2. Native neural MP3 fetch + atomic disk cache
 *   3. Local offline Piper de_DE fallback (when locale is German and model is present)
 */
async function getTtsAudio(rawText, options) {
  const text = normalizeText(rawText);
  if (!text) return { ok: false, error: "Empty text" };

  const locale = String((options && options.locale) || DEFAULT_LOCALE);
  const key = getCacheKey(text, locale);

  const cached = readCachedAudio(key);
  if (cached) return { ...cached, locale };

  if (inFlight.has(key)) return inFlight.get(key);

  const job = (async () => {
    try {
      const mp3Buf = await fetchGoogleTtsMp3(text, locale);
      writeCacheAtomic(path.join(TTS_CACHE_DIR, `${key}.mp3`), mp3Buf);
      return {
        ok: true,
        locale,
        mimeType: "audio/mpeg",
        base64: mp3Buf.toString("base64"),
        cached: false,
        engine: `google-${locale}`,
      };
    } catch (netErr) {
      if (locale.toLowerCase().startsWith("de")) {
        const wavBuf = synthesizeOfflinePiperGerman(text);
        if (wavBuf) {
          writeCacheAtomic(path.join(TTS_CACHE_DIR, `${key}.wav`), wavBuf);
          return {
            ok: true,
            locale,
            mimeType: "audio/wav",
            base64: wavBuf.toString("base64"),
            cached: false,
            engine: "piper-de-DE",
          };
        }
      }
      return {
        ok: false,
        locale,
        error: netErr && netErr.message ? netErr.message : `TTS (${locale}) unavailable`,
      };
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, job);
  return job;
}

module.exports = {
  TTS_CACHE_DIR,
  DEFAULT_LOCALE,
  normalizeText,
  getCacheKey,
  isValidMp3Buffer,
  getTtsAudio,
  getGermanTtsAudio: (text, opts) => getTtsAudio(text, { locale: "de-DE", ...(opts || {}) }),
};
