"use strict";

const { parentPort, workerData } = require("worker_threads");
const fs = require("fs");
const path = require("path");
const os = require("os");

const TARGET_RATE = 16000;

// NVIDIA Parakeet TDT 0.6B v2 (int8) — Top-accuracy offline English ASR with native punctuation & casing
const PARAKEET_BASE_URL =
  "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/main";
const PARAKEET_FILES = [
  { name: "encoder.int8.onnx", expectedMb: 652 },
  { name: "decoder.int8.onnx", expectedMb: 7.3 },
  { name: "joiner.int8.onnx", expectedMb: 1.7 },
  { name: "tokens.txt", expectedMb: 0.01 },
];

// OpenAI Whisper Large-v3-Turbo (int8 via sherpa-onnx) — Multilingual ASR for Urdu, Hindi, Arabic, Spanish, Italian, German, etc.!
const WHISPER_TURBO_BASE_URL =
  "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/main";
const WHISPER_TURBO_FILES = [
  { name: "turbo-encoder.int8.onnx", expectedMb: 644 },
  { name: "turbo-decoder.int8.onnx", expectedMb: 344 },
  { name: "turbo-tokens.txt", expectedMb: 0.8 },
];

const SILERO_VAD_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx";

const MODELS_ROOT =
  (workerData && workerData.modelsRoot) ||
  path.join(process.env.HOME || process.env.USERPROFILE || ".", ".deutschstream", "models");

const PARAKEET_DIR = path.join(MODELS_ROOT, "parakeet-tdt-0.6b-v2-int8");
const WHISPER_DIR = path.join(MODELS_ROOT, "whisper-turbo-int8");
const VAD_DIR = path.join(MODELS_ROOT, "silero-vad");

let sherpa = null;
let recognizer = null;
let vadPath = "";
let activeProvider = "cpu";
let activeModelName = "Parakeet TDT 0.6B v2";

function selectAsrEngine(sourceLang) {
  const lang = String(sourceLang || "en").toLowerCase();
  if (!lang || lang === "en") {
    return {
      engine: "parakeet",
      modelName: "Parakeet TDT 0.6B v2",
      language: "en",
      dir: PARAKEET_DIR,
      baseUrl: PARAKEET_BASE_URL,
      files: PARAKEET_FILES,
    };
  }
  return {
    engine: "whisper-turbo",
    modelName: `Whisper Large-v3-Turbo (${lang.toUpperCase()})`,
    language: lang,
    dir: WHISPER_DIR,
    baseUrl: WHISPER_TURBO_BASE_URL,
    files: WHISPER_TURBO_FILES,
  };
}

async function downloadFile(url, destPath, onPct) {
  const tmpPath = `${destPath}.part`;
  const resp = await fetch(url, { redirect: "follow" });
  if (!resp.ok) {
    throw new Error(`Failed downloading ${path.basename(destPath)} (HTTP ${resp.status})`);
  }

  const total = Number(resp.headers.get("content-length")) || 0;
  let received = 0;

  const writer = fs.createWriteStream(tmpPath);
  const reader = resp.body.getReader();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      writer.write(Buffer.from(value));
      if (total > 0 && onPct) {
        onPct(Math.min(100, Math.round((received / total) * 100)));
      }
    }
    await new Promise((resolve, reject) => {
      writer.end((err) => (err ? reject(err) : resolve()));
    });
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      writer.destroy();
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
    throw err;
  }
}

async function ensureModels(spec) {
  if (!fs.existsSync(spec.dir)) fs.mkdirSync(spec.dir, { recursive: true });
  if (!fs.existsSync(VAD_DIR)) fs.mkdirSync(VAD_DIR, { recursive: true });

  for (let i = 0; i < spec.files.length; i++) {
    const file = spec.files[i];
    const dest = path.join(spec.dir, file.name);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 100) continue;

    parentPort.postMessage({
      type: "progress",
      status: "downloading",
      progress: 0,
      message: `Downloading ${spec.modelName} (${i + 1}/${spec.files.length}): ${file.name} (~${file.expectedMb} MB)...`,
    });

    let lastPct = -1;
    await downloadFile(`${spec.baseUrl}/${file.name}`, dest, (pct) => {
      if (pct > lastPct && (pct >= lastPct + 5 || pct === 100)) {
        lastPct = pct;
        parentPort.postMessage({
          type: "progress",
          status: "downloading",
          progress: pct,
          message: `Downloading ${spec.modelName} (${pct}%)...`,
        });
      }
    });
  }

  vadPath = path.join(VAD_DIR, "silero_vad.onnx");
  if (!fs.existsSync(vadPath) || fs.statSync(vadPath).size < 1000) {
    parentPort.postMessage({
      type: "progress",
      status: "downloading",
      progress: 90,
      message: "Downloading Silero VAD (~1.8 MB)...",
    });
    await downloadFile(SILERO_VAD_URL, vadPath);
  }
}

function cleanText(raw) {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;!?])/g, "$1")
    .trim();
}

/**
 * Splits a long transcribed speech segment (>12 words) into crisp 1-2 line subtitle cues
 * distributed proportionally by character count across [startTime, endTime].
 */
function splitSegmentIntoReadableCues(text, startTime, endTime, maxWordsPerCue) {
  const clean = cleanText(text);
  if (!clean) return [];

  const maxWords = maxWordsPerCue || 11;
  const words = clean.split(" ");
  if (words.length <= maxWords) {
    return [{ startTime, endTime: Math.max(startTime + 0.5, endTime), text: clean }];
  }

  // First split on natural sentence punctuation (. ! ? plus Urdu/Arabic ۔ ؟ and Hindi ।)
  const sentences = clean.split(/(?<=[.!?۔؟।])\s+/).filter(Boolean);
  const rawParts = [];
  for (const s of sentences) {
    const sw = s.split(" ");
    if (sw.length <= maxWords) {
      rawParts.push(s);
    } else {
      for (let i = 0; i < sw.length; i += maxWords) {
        rawParts.push(sw.slice(i, i + maxWords).join(" "));
      }
    }
  }

  const totalChars = rawParts.reduce((acc, p) => acc + Math.max(1, p.length), 0);
  const dur = Math.max(0.6, endTime - startTime);
  const cues = [];
  let cursor = startTime;

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    const frac = Math.max(1, part.length) / totalChars;
    const partEnd = i === rawParts.length - 1 ? endTime : cursor + dur * frac;
    cues.push({
      startTime: Number(cursor.toFixed(3)),
      endTime: Number(Math.max(cursor + 0.45, partEnd).toFixed(3)),
      text: part,
    });
    cursor = partEnd;
  }
  return cues;
}

function computeRms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (samples.length || 1));
}

function decodeClip(samples) {
  if (!recognizer || !samples || samples.length < TARGET_RATE * 0.2) return "";
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: TARGET_RATE, samples });
  recognizer.decode(stream);
  const res = recognizer.getResult(stream);
  return cleanText(res && res.text ? res.text : "");
}

function extractSpeechSegments(samples16k) {
  const segments = [];
  if (sherpa && typeof sherpa.Vad === "function" && vadPath && fs.existsSync(vadPath)) {
    const vad = new sherpa.Vad(
      {
        sileroVad: {
          model: vadPath,
          threshold: 0.35,
          minSilenceDuration: 0.45,
          minSpeechDuration: 0.2,
          maxSpeechDuration: 7.5,
          windowSize: 512,
        },
        sampleRate: TARGET_RATE,
        bufferSizeInSeconds: 60,
        numThreads: 1,
        provider: "cpu",
        debug: 0,
      },
      60
    );

    const step = 512;
    for (let off = 0; off < samples16k.length; off += step) {
      const end = Math.min(samples16k.length, off + step);
      const frame = samples16k.subarray(off, end);
      if (frame.length < step) {
        const padded = new Float32Array(step);
        padded.set(frame);
        vad.acceptWaveform(padded);
      } else {
        vad.acceptWaveform(frame);
      }
      while (!vad.isEmpty()) {
        let seg = null;
        try {
          seg = vad.front(false);
        } finally {
          vad.pop();
        }
        if (seg && seg.samples && seg.samples.length >= TARGET_RATE * 0.2) {
          const segStart = (Number(seg.start) || 0) / TARGET_RATE;
          const segDur = seg.samples.length / TARGET_RATE;
          segments.push({
            startOffset: segStart,
            endOffset: segStart + segDur,
            samples: seg.samples,
          });
        }
      }
    }

    if (typeof vad.flush === "function") {
      vad.flush();
      while (!vad.isEmpty()) {
        let seg = null;
        try {
          seg = vad.front(false);
        } finally {
          vad.pop();
        }
        if (seg && seg.samples && seg.samples.length >= TARGET_RATE * 0.2) {
          const segStart = (Number(seg.start) || 0) / TARGET_RATE;
          const segDur = seg.samples.length / TARGET_RATE;
          segments.push({
            startOffset: segStart,
            endOffset: segStart + segDur,
            samples: seg.samples,
          });
        }
      }
    }
  }

  // Fallback if VAD found nothing on a chunk that clearly contains audio
  if (segments.length === 0 && computeRms(samples16k) >= 0.004) {
    const winLen = TARGET_RATE * 8;
    for (let off = 0; off < samples16k.length; off += winLen) {
      const slice = samples16k.subarray(off, Math.min(samples16k.length, off + winLen));
      if (slice.length >= TARGET_RATE * 0.3 && computeRms(slice) >= 0.004) {
        segments.push({
          startOffset: off / TARGET_RATE,
          endOffset: (off + slice.length) / TARGET_RATE,
          samples: slice,
        });
      }
    }
  }

  return segments;
}

async function initRecognizer(config) {
  const requestedDevice = (config && config.device) || "cpu";
  const sourceLang = (config && config.sourceLang) || "en";
  const spec = selectAsrEngine(sourceLang);

  sherpa = require("sherpa-onnx-node");
  if (typeof sherpa.setExternalBufferEnabled === "function") {
    sherpa.setExternalBufferEnabled(false);
  }

  await ensureModels(spec);

  parentPort.postMessage({
    type: "progress",
    status: "loading",
    progress: 92,
    message: `Loading ${spec.modelName} (${requestedDevice.toUpperCase()})...`,
  });

  const cpuCount = Math.max(1, (os.cpus() || []).length);
  const cpuThreads = Math.min(4, Math.max(2, Math.floor(cpuCount / 2)));
  const candidates = requestedDevice === "gpu" ? ["cuda", "cpu"] : ["cpu"];

  let lastErr = null;
  for (const provider of candidates) {
    try {
      if (spec.engine === "whisper-turbo") {
        recognizer = new sherpa.OfflineRecognizer({
          featConfig: { sampleRate: TARGET_RATE, featureDim: 80 },
          modelConfig: {
            whisper: {
              encoder: path.join(spec.dir, "turbo-encoder.int8.onnx"),
              decoder: path.join(spec.dir, "turbo-decoder.int8.onnx"),
              language: spec.language,
              task: "transcribe",
              tailPaddings: -1,
            },
            tokens: path.join(spec.dir, "turbo-tokens.txt"),
            numThreads: provider === "cpu" ? cpuThreads : 1,
            provider,
            debug: 0,
          },
          decodingMethod: "greedy_search",
        });
      } else {
        recognizer = new sherpa.OfflineRecognizer({
          featConfig: { sampleRate: TARGET_RATE, featureDim: 80 },
          modelConfig: {
            transducer: {
              encoder: path.join(spec.dir, "encoder.int8.onnx"),
              decoder: path.join(spec.dir, "decoder.int8.onnx"),
              joiner: path.join(spec.dir, "joiner.int8.onnx"),
            },
            tokens: path.join(spec.dir, "tokens.txt"),
            modelType: "nemo_transducer",
            numThreads: provider === "cpu" ? cpuThreads : 1,
            provider,
            debug: 0,
          },
          decodingMethod: "greedy_search",
        });
      }
      activeProvider = provider;
      activeModelName = spec.modelName;
      break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!recognizer) {
    throw lastErr || new Error(`Failed to load ${spec.modelName}`);
  }

  parentPort.postMessage({
    type: "ready",
    provider: activeProvider,
    engine: spec.engine,
    modelName: activeModelName,
    sourceLang: spec.language,
  });
}

function transcribeChunk(msg) {
  const t0 = Date.now();
  const chunkStartSec = Number(msg.chunkStartSec) || 0;
  const samples =
    msg.samples instanceof Float32Array ? msg.samples : new Float32Array(msg.samples || []);

  if (!recognizer || samples.length < TARGET_RATE * 0.2) {
    parentPort.postMessage({
      type: "chunk-result",
      jobId: msg.jobId,
      chunkIndex: msg.chunkIndex,
      chunkStartSec,
      chunkEndSec: chunkStartSec + samples.length / TARGET_RATE,
      cues: [],
      decodeMs: Date.now() - t0,
    });
    return;
  }

  const segments = extractSpeechSegments(samples);
  const cues = [];
  for (const seg of segments) {
    const text = decodeClip(seg.samples);
    if (!text) continue;
    const absStart = chunkStartSec + seg.startOffset;
    const absEnd = chunkStartSec + seg.endOffset;
    const parts = splitSegmentIntoReadableCues(text, absStart, absEnd, 11);
    for (const p of parts) {
      cues.push(p);
    }
  }

  parentPort.postMessage({
    type: "chunk-result",
    jobId: msg.jobId,
    chunkIndex: msg.chunkIndex,
    chunkStartSec,
    chunkEndSec: chunkStartSec + samples.length / TARGET_RATE,
    cues,
    decodeMs: Date.now() - t0,
  });
}

if (parentPort) {
  parentPort.on("message", async (msg) => {
    if (!msg || typeof msg !== "object") return;
    try {
      if (msg.type === "init") {
        await initRecognizer(msg.config);
      } else if (msg.type === "transcribe-chunk") {
        transcribeChunk(msg);
      }
    } catch (err) {
      parentPort.postMessage({
        type: "error",
        jobId: msg.jobId,
        error: err && err.message ? err.message : String(err),
      });
    }
  });
}

module.exports = {
  selectAsrEngine,
  splitSegmentIntoReadableCues,
  WHISPER_TURBO_BASE_URL,
  WHISPER_TURBO_FILES,
};
