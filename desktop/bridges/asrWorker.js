"use strict";

const { parentPort, workerData } = require("worker_threads");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");

const TARGET_RATE = 16000;

// 1. NVIDIA Parakeet TDT 0.6B v2 (int8) — Top-accuracy offline English ASR with native punctuation & casing
const PARAKEET_BASE_URL =
  "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/main";
const PARAKEET_FILES = [
  { name: "encoder.int8.onnx", expectedMb: 652 },
  { name: "decoder.int8.onnx", expectedMb: 7.3 },
  { name: "joiner.int8.onnx", expectedMb: 1.7 },
  { name: "tokens.txt", expectedMb: 0.01 },
];

// 2. Streaming Zipformer HD (GigaSpeech + LibriSpeech int8) — Fast ~200ms streaming preview / lightweight CPU mode
const ZIPFORMER_BASE_URL =
  "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26/resolve/main";
const ZIPFORMER_FILES = [
  { name: "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx", expectedMb: 67.8 },
  { name: "decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx", expectedMb: 1.3 },
  { name: "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx", expectedMb: 0.3 },
  { name: "tokens.txt", expectedMb: 0.01 },
];

// 3. Silero VAD (~1.8 MB) — Accurate speech/pause endpointing (prevents music/silence hallucinations)
const SILERO_VAD_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx";

// 4. Lightweight English Punctuation Model (~29 MB archive) — Adds punctuation to Zipformer output
const PUNCT_ARCHIVE_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/punctuation-models/sherpa-onnx-online-punct-en-2024-08-06.tar.bz2";

const MODELS_ROOT =
  (workerData && workerData.modelsRoot) ||
  path.join(process.env.HOME || process.env.USERPROFILE || ".", ".deutschstream", "models");

const PARAKEET_DIR = path.join(MODELS_ROOT, "parakeet-tdt-0.6b-v2-int8");
const ZIPFORMER_DIR = path.join(MODELS_ROOT, "zipformer-en-2023-06-26");
const VAD_DIR = path.join(MODELS_ROOT, "silero-vad");
const PUNCT_DIR = path.join(MODELS_ROOT, "online-punct-en-2024-08-06");
const HOTWORDS_FILE = path.join(MODELS_ROOT, "hotwords.txt");

let sherpa = null;
let parakeetRecognizer = null;
let zipformerRecognizer = null;
let zipformerStream = null;
let vad = null;
let punctuator = null;
let resampler = null;
let resamplerInputRate = 0;

let activeConfig = {
  asrMode: "parakeet", // "parakeet" | "hybrid" | "zipformer"
  asrDevice: "auto",   // "auto" | "gpu" | "cpu"
  beamWidth: 8,
  hotwords: "",
  enablePunctuation: true,
};
let activeProvider = "cpu";
let gpuFallbackNote = "";

// Streaming state
let lastZipText = "";
let prevZipWords = [];
let lockedZipPrefix = [];
let activeSpeechChunks = [];
let activeSpeechSamples = 0;
let lastPreviewAt = 0;
let lastEnergyVoiceAt = 0;
let lastParakeetDecodeMs = 0;

function formatAsrText(raw, preservePunctuation) {
  const clean = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";

  if (preservePunctuation && /[a-z]/.test(clean)) {
    // Parakeet TDT v2 & punctuator already output true casing and punctuation
    return clean.replace(/\s+([,.;!?])/g, "$1");
  }

  const lower = clean.toLowerCase();
  return lower
    .replace(/(^|[.!?]\s+)([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase())
    .replace(/\bi\b/g, "I")
    .replace(/\bi'([a-z]+)/g, "I'$1");
}

function paginateLongText(text, maxWords) {
  if (!text) return "";
  const words = text.split(" ");
  if (words.length <= maxWords) return text;
  const pageStart = Math.floor((words.length - 1) / maxWords) * maxWords;
  return words.slice(pageStart).join(" ");
}

/**
 * Stabilizes streaming partial hypotheses by locking prefix words that stay
 * identical across consecutive frames (eliminates subtitle jitter).
 */
function stabilizeStreamingText(text) {
  const words = text ? text.split(" ") : [];
  if (words.length === 0) return "";

  let commonLen = 0;
  const limit = Math.min(prevZipWords.length, words.length);
  while (commonLen < limit && prevZipWords[commonLen].toLowerCase() === words[commonLen].toLowerCase()) {
    commonLen++;
  }

  if (commonLen > lockedZipPrefix.length) {
    lockedZipPrefix = words.slice(0, commonLen);
  }
  prevZipWords = words;

  if (lockedZipPrefix.length > 0 && words.length >= lockedZipPrefix.length) {
    return [...lockedZipPrefix, ...words.slice(lockedZipPrefix.length)].join(" ");
  }
  return text;
}

function resetStreamingStabilizer() {
  lastZipText = "";
  prevZipWords = [];
  lockedZipPrefix = [];
}

function concatFloat32(chunks, totalLength) {
  const out = new Float32Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function computeRms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / (samples.length || 1));
}

function resampleJsFallback(samples, srcRate, dstRate) {
  const ratio = srcRate / dstRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  if (Math.abs(ratio - Math.round(ratio)) < 0.001) {
    const step = Math.round(ratio);
    const inv = 1 / step;
    for (let i = 0; i < outLen; i++) {
      let acc = 0;
      const base = i * step;
      for (let k = 0; k < step; k++) acc += samples[base + k];
      out[i] = acc * inv;
    }
    return out;
  }
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return out;
}

function resampleTo16k(samples, sampleRate) {
  const rate = Number(sampleRate) > 0 ? Math.round(Number(sampleRate)) : TARGET_RATE;
  const float32 = samples instanceof Float32Array ? samples : new Float32Array(samples);
  if (rate === TARGET_RATE) return float32;

  try {
    if (sherpa && typeof sherpa.LinearResampler === "function") {
      if (!resampler || resamplerInputRate !== rate) {
        resampler = new sherpa.LinearResampler(rate, TARGET_RATE);
        resamplerInputRate = rate;
      }
      return resampler.resample(float32);
    }
  } catch (_) {
    resampler = null;
    resamplerInputRate = 0;
  }
  return resampleJsFallback(float32, rate, TARGET_RATE);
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

async function ensureModelFiles(dir, baseUrl, files, label) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const dest = path.join(dir, file.name);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 100) {
      continue;
    }

    parentPort.postMessage({
      type: "progress",
      status: "downloading",
      file: file.name,
      progress: 0,
      message: `Downloading ${label} (${i + 1}/${files.length}): ${file.name} (~${file.expectedMb} MB)...`,
    });

    let lastReported = -1;
    await downloadFile(`${baseUrl}/${file.name}`, dest, (pct) => {
      if (pct > lastReported && (pct >= lastReported + 5 || pct === 100)) {
        lastReported = pct;
        parentPort.postMessage({
          type: "progress",
          status: "downloading",
          file: file.name,
          progress: pct,
          message: `Downloading ${label} (${pct}%)...`,
        });
      }
    });
  }
}

async function ensureSileroVad() {
  if (!fs.existsSync(VAD_DIR)) {
    fs.mkdirSync(VAD_DIR, { recursive: true });
  }
  const vadPath = path.join(VAD_DIR, "silero_vad.onnx");
  if (!fs.existsSync(vadPath) || fs.statSync(vadPath).size < 1000) {
    parentPort.postMessage({
      type: "progress",
      status: "downloading",
      progress: 10,
      message: "Downloading Silero VAD (~1.8 MB)...",
    });
    await downloadFile(SILERO_VAD_URL, vadPath);
  }
  return vadPath;
}

function findFileRecursive(dir, predicate) {
  if (!fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const hit = findFileRecursive(full, predicate);
      if (hit) return hit;
    } else if (predicate(e.name)) {
      return full;
    }
  }
  return null;
}

async function ensurePunctuationModel() {
  const existingModel = findFileRecursive(PUNCT_DIR, (n) => n.endsWith(".onnx"));
  const existingVocab = findFileRecursive(PUNCT_DIR, (n) => n.includes("bpe"));
  if (existingModel && existingVocab) {
    return { model: existingModel, bpeVocab: existingVocab };
  }

  if (!fs.existsSync(PUNCT_DIR)) {
    fs.mkdirSync(PUNCT_DIR, { recursive: true });
  }
  const archivePath = path.join(PUNCT_DIR, "punct.tar.bz2");
  try {
    parentPort.postMessage({
      type: "progress",
      status: "downloading",
      progress: 50,
      message: "Downloading English punctuation model (~29 MB)...",
    });
    await downloadFile(PUNCT_ARCHIVE_URL, archivePath);
    await new Promise((resolve, reject) => {
      execFile("tar", ["-xjf", archivePath, "-C", PUNCT_DIR], { timeout: 60000 }, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    try {
      fs.unlinkSync(archivePath);
    } catch (_) {}
  } catch (_) {
    // Punctuation is an optional enhancement; never block ASR if tar/download fails
    return null;
  }

  const model = findFileRecursive(PUNCT_DIR, (n) => n.endsWith(".onnx"));
  const bpeVocab = findFileRecursive(PUNCT_DIR, (n) => n.includes("bpe"));
  return model && bpeVocab ? { model, bpeVocab } : null;
}

function writeHotwordsFile(rawHotwords, tokensPath) {
  const lines = String(rawHotwords || "")
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";

  let tokenSet = null;
  if (tokensPath && fs.existsSync(tokensPath)) {
    tokenSet = new Set();
    const raw = fs.readFileSync(tokensPath, "utf8").split(/\r?\n/);
    for (const row of raw) {
      const tok = row.trim().split(/\s+/)[0];
      if (tok && !tok.startsWith("<")) tokenSet.add(tok);
    }
  }

  const encodedLines = [];
  for (const phrase of lines) {
    if (!tokenSet) {
      encodedLines.push(phrase.toUpperCase());
      continue;
    }
    const words = phrase
      .toUpperCase()
      .replace(/[^A-Z0-9'\s]/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const pieces = [];
    for (const w of words) {
      let s = `\u2581${w}`;
      let idx = 0;
      let ok = true;
      while (idx < s.length) {
        let matched = "";
        for (let end = s.length; end > idx; end--) {
          const cand = s.slice(idx, end);
          if (tokenSet.has(cand)) {
            matched = cand;
            break;
          }
        }
        if (!matched) {
          ok = false;
          break;
        }
        pieces.push(matched);
        idx += matched.length;
      }
      if (!ok) {
        pieces.length = 0;
        break;
      }
    }
    if (pieces.length > 0) {
      encodedLines.push(pieces.join(" "));
    }
  }

  if (encodedLines.length === 0) return "";
  if (!fs.existsSync(MODELS_ROOT)) {
    fs.mkdirSync(MODELS_ROOT, { recursive: true });
  }
  fs.writeFileSync(HOTWORDS_FILE, encodedLines.join("\n") + "\n", "utf8");
  return HOTWORDS_FILE;
}

function getProviderCandidates(requestedDevice) {
  if (requestedDevice === "cpu") return ["cpu"];
  if (process.platform === "win32") {
    // Prefer CUDA on NVIDIA RTX GPUs, then DirectML, then CPU safety fallback
    return ["cuda", "directml", "cpu"];
  }
  if (process.platform === "linux") {
    return ["cuda", "cpu"];
  }
  if (process.platform === "darwin") {
    return ["coreml", "cpu"];
  }
  return ["cpu"];
}

function hasCudaRuntimeFiles() {
  if (process.platform !== "win32") return true;
  try {
    const winPkgDir = path.dirname(require.resolve("sherpa-onnx-win-x64/package.json"));
    const marker = path.join(winPkgDir, ".gpu-provider.json");
    if (fs.existsSync(marker)) {
      const meta = JSON.parse(fs.readFileSync(marker, "utf8"));
      return meta && meta.provider ? String(meta.provider) : true;
    }
    // Also detect manual DLL drop-in (onnxruntime_providers_cuda.dll / directml.dll)
    const files = fs.readdirSync(winPkgDir).map((f) => f.toLowerCase());
    if (files.some((f) => f.includes("providers_cuda") || f.includes("cudart"))) return "cuda";
    if (files.some((f) => f.includes("directml"))) return "directml";
    return false;
  } catch (_) {
    return false;
  }
}

function createParakeetWithProvider(requestedDevice) {
  const cpuCount = Math.max(1, (os.cpus() || []).length);
  const cpuThreads = Math.min(4, Math.max(2, Math.floor(cpuCount / 2)));
  const candidates = getProviderCandidates(requestedDevice);
  const installedGpu = hasCudaRuntimeFiles();

  // If user requested GPU/Auto on Windows but hasn't installed the CUDA/DirectML DLLs yet,
  // avoid silently crashing and give an honest, actionable fallback note.
  let effectiveCandidates = candidates;
  if (process.platform === "win32" && requestedDevice !== "cpu") {
    if (installedGpu === "cuda") {
      effectiveCandidates = ["cuda", "cpu"];
    } else if (installedGpu === "directml") {
      effectiveCandidates = ["directml", "cpu"];
    } else if (installedGpu === false) {
      effectiveCandidates = ["cpu"];
      if (!gpuFallbackNote) {
        gpuFallbackNote =
          requestedDevice === "gpu"
            ? "Using CPU (run 'npm run setup-gpu' in desktop/ to enable RTX CUDA GPU)"
            : "CPU mode (run 'npm run setup-gpu' in desktop/ for RTX GPU)";
      }
    }
  }

  let lastErr = null;
  for (const provider of effectiveCandidates) {
    try {
      const rec = new sherpa.OfflineRecognizer({
        featConfig: {
          sampleRate: TARGET_RATE,
          featureDim: 80,
        },
        modelConfig: {
          transducer: {
            encoder: path.join(PARAKEET_DIR, "encoder.int8.onnx"),
            decoder: path.join(PARAKEET_DIR, "decoder.int8.onnx"),
            joiner: path.join(PARAKEET_DIR, "joiner.int8.onnx"),
          },
          tokens: path.join(PARAKEET_DIR, "tokens.txt"),
          modelType: "nemo_transducer",
          numThreads: provider === "cpu" ? cpuThreads : 1,
          provider,
          debug: 0,
        },
        decodingMethod: "greedy_search",
      });
      activeProvider = provider;
      return rec;
    } catch (err) {
      lastErr = err;
      if (provider !== "cpu") {
        gpuFallbackNote = `${provider.toUpperCase()} unavailable — fell back to CPU`;
      }
    }
  }
  throw lastErr || new Error("Failed to initialize Parakeet TDT 0.6B v2 recognizer");
}

function createZipformerRecognizer(config) {
  const beamWidth = Math.max(2, Math.min(16, Number(config.beamWidth) || 8));
  const tokensPath = path.join(ZIPFORMER_DIR, "tokens.txt");
  const hotwordsPath = writeHotwordsFile(config.hotwords, tokensPath);

  const recConfig = {
    featConfig: {
      sampleRate: TARGET_RATE,
      featureDim: 80,
    },
    modelConfig: {
      transducer: {
        encoder: path.join(ZIPFORMER_DIR, "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx"),
        decoder: path.join(ZIPFORMER_DIR, "decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx"),
        joiner: path.join(ZIPFORMER_DIR, "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx"),
      },
      tokens: path.join(ZIPFORMER_DIR, "tokens.txt"),
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
    decodingMethod: "modified_beam_search",
    maxActivePaths: beamWidth,
    enableEndpoint: 1,
    rule1MinTrailingSilence: 1.8,
    rule2MinTrailingSilence: 0.65,
    rule3MinUtteranceLength: 20,
  };

  if (hotwordsPath) {
    recConfig.hotwordsFile = hotwordsPath;
    recConfig.hotwordsScore = 1.5;
  }

  return new sherpa.OnlineRecognizer(recConfig);
}

function prependWindowsGpuDllPath() {
  if (process.platform !== "win32") return;
  try {
    const winPkgDir = path.dirname(require.resolve("sherpa-onnx-win-x64/package.json"));
    const curPath = process.env.PATH || process.env.Path || "";
    if (!curPath.toLowerCase().includes(winPkgDir.toLowerCase())) {
      process.env.PATH = `${winPkgDir};${curPath}`;
    }
  } catch (_) {}
}

function tryRestoreWindowsCpuBackup() {
  if (process.platform !== "win32") return false;
  try {
    const winPkgDir = path.dirname(require.resolve("sherpa-onnx-win-x64/package.json"));
    const backupDir = path.join(winPkgDir, ".cpu-backup");
    const marker = path.join(winPkgDir, ".gpu-provider.json");
    if (!fs.existsSync(backupDir)) return false;
    for (const name of fs.readdirSync(backupDir)) {
      fs.copyFileSync(path.join(backupDir, name), path.join(winPkgDir, name));
    }
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
    return true;
  } catch (_) {
    return false;
  }
}

async function initEngine(incomingConfig) {
  activeConfig = { ...activeConfig, ...(incomingConfig || {}) };
  const mode = activeConfig.asrMode || "parakeet";
  const device = activeConfig.asrDevice || "auto";

  // Reset fallback note before load
  gpuFallbackNote = "";

  // Ensure bundled CUDA 12 / cuDNN 9 DLLs inside sherpa-onnx-win-x64 are discoverable on Windows
  prependWindowsGpuDllPath();

  try {
    sherpa = require("sherpa-onnx-node");
  } catch (firstErr) {
    // If CUDA DLLs were installed via setup-gpu without CUDA 12 / cuDNN 9 on PATH (or ABI mismatch),
    // auto-restore the backed-up CPU DLLs so Live Audio works immediately instead of failing!
    if (tryRestoreWindowsCpuBackup()) {
      try {
        delete require.cache[require.resolve("sherpa-onnx-node")];
        sherpa = require("sherpa-onnx-node");
        gpuFallbackNote =
          "CUDA DLLs failed to load (install CUDA 12 + cuDNN 9 on PATH) — auto-restored CPU mode!";
      } catch (retryErr) {
        throw new Error(
          `Failed loading sherpa-onnx-node: ${retryErr && retryErr.message ? retryErr.message : retryErr}`
        );
      }
    } else {
      throw new Error(
        `Failed loading sherpa-onnx-node (${firstErr && firstErr.message ? firstErr.message : firstErr}). Run "npm install" inside desktop/.`
      );
    }
  }

  // CRITICAL for Electron V8 memory cage safety
  if (typeof sherpa.setExternalBufferEnabled === "function") {
    sherpa.setExternalBufferEnabled(false);
  }

  // Clean up any previous instances if re-initializing
  parakeetRecognizer = null;
  zipformerRecognizer = null;
  zipformerStream = null;
  vad = null;
  punctuator = null;
  activeSpeechChunks = [];
  activeSpeechSamples = 0;
  resetStreamingStabilizer();
  activeProvider = "cpu";

  const needsParakeet = mode === "parakeet" || mode === "hybrid";
  const needsZipformer = mode === "zipformer" || mode === "hybrid";

  if (needsParakeet) {
    await ensureModelFiles(PARAKEET_DIR, PARAKEET_BASE_URL, PARAKEET_FILES, "Parakeet TDT 0.6B v2");
    const vadPath = await ensureSileroVad();
    parentPort.postMessage({
      type: "progress",
      status: "loading",
      progress: 85,
      message: `Loading Parakeet TDT 0.6B v2 (${device.toUpperCase()}) + Silero VAD...`,
    });
    parakeetRecognizer = createParakeetWithProvider(device);
    if (typeof sherpa.Vad === "function") {
      vad = new sherpa.Vad(
        {
          sileroVad: {
            model: vadPath,
            threshold: 0.38,
            minSilenceDuration: 0.55,
            minSpeechDuration: 0.2,
            maxSpeechDuration: 8.0,
            windowSize: 512,
          },
          sampleRate: TARGET_RATE,
          bufferSizeInSeconds: 30,
          numThreads: 1,
          provider: "cpu",
          debug: 0,
        },
        30
      );
    }
  }

  if (needsZipformer) {
    await ensureModelFiles(ZIPFORMER_DIR, ZIPFORMER_BASE_URL, ZIPFORMER_FILES, "Zipformer HD");
    parentPort.postMessage({
      type: "progress",
      status: "loading",
      progress: 92,
      message: "Loading Zipformer HD streaming decoder...",
    });
    zipformerRecognizer = createZipformerRecognizer(activeConfig);
    zipformerStream = zipformerRecognizer.createStream();

    // Load English punctuation model for pure Zipformer mode (Parakeet already punctuates natively!)
    if (mode === "zipformer" && activeConfig.enablePunctuation && typeof sherpa.OnlinePunctuation === "function") {
      const punctFiles = await ensurePunctuationModel();
      if (punctFiles) {
        try {
          punctuator = new sherpa.OnlinePunctuation({
            model: {
              cnnBilstm: punctFiles.model,
              bpeVocab: punctFiles.bpeVocab,
              numThreads: 1,
              provider: "cpu",
              debug: 0,
            },
          });
        } catch (_) {
          punctuator = null;
        }
      }
    }
  }

  const modeLabel =
    mode === "hybrid"
      ? `Two-Pass Hybrid (Zipformer + Parakeet ${activeProvider.toUpperCase()})`
      : mode === "parakeet"
      ? `Parakeet TDT 0.6B v2 (${activeProvider.toUpperCase()})`
      : `Zipformer HD (CPU, beam ${activeConfig.beamWidth || 8})`;

  const readyMsg = gpuFallbackNote ? `${modeLabel} — ${gpuFallbackNote}` : `${modeLabel} ready`;

  parentPort.postMessage({
    type: "progress",
    status: "ready",
    progress: 100,
    provider: activeProvider,
    mode,
    note: gpuFallbackNote,
    message: readyMsg,
  });
  parentPort.postMessage({
    type: "ready",
    provider: activeProvider,
    mode,
    note: gpuFallbackNote,
  });
}

function decodeWithParakeet(samples16k) {
  if (!parakeetRecognizer || !samples16k || samples16k.length < TARGET_RATE * 0.2) return "";
  const t0 = Date.now();
  const stream = parakeetRecognizer.createStream();
  stream.acceptWaveform({ sampleRate: TARGET_RATE, samples: samples16k });
  parakeetRecognizer.decode(stream);
  const res = parakeetRecognizer.getResult(stream);
  lastParakeetDecodeMs = Date.now() - t0;
  return formatAsrText(res && res.text ? res.text : "", true);
}

function applyPunctuation(text) {
  if (!text) return "";
  if (punctuator && typeof punctuator.addPunct === "function") {
    try {
      const p = punctuator.addPunct(text.toLowerCase());
      if (p && p.trim()) return formatAsrText(p, true);
    } catch (_) {}
  }
  return formatAsrText(text, false);
}

function handleZipformerFrame(samples16k, emitFinal) {
  if (!zipformerRecognizer || !zipformerStream) return;

  zipformerStream.acceptWaveform({ sampleRate: TARGET_RATE, samples: samples16k });
  while (zipformerRecognizer.isReady(zipformerStream)) {
    zipformerRecognizer.decode(zipformerStream);
  }

  const res = zipformerRecognizer.getResult(zipformerStream);
  const raw = res && res.text ? res.text : "";
  const formatted = formatAsrText(raw, false);
  const isEndpoint = zipformerRecognizer.isEndpoint(zipformerStream);

  if (formatted) {
    const stabilized = stabilizeStreamingText(formatted);
    const displayText = paginateLongText(stabilized, 14);

    if (emitFinal && isEndpoint) {
      const punctuated = applyPunctuation(stabilized);
      const pWords = punctuated ? punctuated.split(" ") : [];
      const finalText = pWords.length > 18 ? pWords.slice(-18).join(" ") : punctuated;
      if (finalText) {
        parentPort.postMessage({
          type: "transcript",
          text: finalText,
          isFinal: true,
          pass: "zipformer",
        });
      }
      zipformerRecognizer.reset(zipformerStream);
      resetStreamingStabilizer();
      return;
    }

    if (displayText && displayText !== lastZipText) {
      lastZipText = displayText;
      parentPort.postMessage({
        type: "transcript",
        text: displayText,
        isFinal: false,
        pass: "preview",
      });
    }
  } else if (emitFinal && isEndpoint && lastZipText) {
    parentPort.postMessage({
      type: "transcript",
      text: applyPunctuation(lastZipText),
      isFinal: true,
      pass: "zipformer",
    });
    zipformerRecognizer.reset(zipformerStream);
    resetStreamingStabilizer();
  }

  if (isEndpoint && !emitFinal) {
    // In hybrid mode, let Parakeet own the final commit, just reset preview buffer cleanly
    zipformerRecognizer.reset(zipformerStream);
    resetStreamingStabilizer();
  }
}

function flushParakeetFallbackBuffer(keepTailOverlap) {
  if (!parakeetRecognizer || activeSpeechSamples < TARGET_RATE * 0.35) {
    activeSpeechChunks = [];
    activeSpeechSamples = 0;
    return;
  }

  const merged = concatFloat32(activeSpeechChunks, activeSpeechSamples);
  const text = decodeWithParakeet(merged);

  if (keepTailOverlap) {
    const tailLen = Math.min(merged.length, Math.floor(TARGET_RATE * 0.45));
    const tail = merged.slice(merged.length - tailLen);
    activeSpeechChunks = [tail];
    activeSpeechSamples = tail.length;
  } else {
    activeSpeechChunks = [];
    activeSpeechSamples = 0;
  }

  if (text) {
    parentPort.postMessage({
      type: "transcript",
      text: paginateLongText(text, 22),
      isFinal: true,
      pass: "final",
      decodeMs: lastParakeetDecodeMs,
    });
    if (zipformerRecognizer && zipformerStream) {
      zipformerRecognizer.reset(zipformerStream);
      resetStreamingStabilizer();
    }
  }
}

function handleAudioFrame(samples, sampleRate, sentAt) {
  if (!samples || samples.length === 0) return;

  // Drop stale frames if CPU falls behind real-time (>2.2s backlog) so captions never drift!
  if (sentAt && Date.now() - sentAt > 2200) {
    return;
  }

  const samples16k = resampleTo16k(samples, sampleRate);
  const mode = activeConfig.asrMode || "parakeet";

  // Mode A: Pure Zipformer Streaming (fastest, ~69 MB)
  if (mode === "zipformer") {
    handleZipformerFrame(samples16k, true);
    return;
  }

  // Mode B (Hybrid): Run Pass 1 Zipformer live preview immediately (~200ms)
  if (mode === "hybrid") {
    handleZipformerFrame(samples16k, false);
  }

  // Pass 2 (Hybrid) or Primary (Parakeet): Silero VAD + Energy Fallback + Parakeet TDT 0.6B v2
  const now = Date.now();
  const rms = computeRms(samples16k);
  const hasVoice = rms >= 0.002;
  if (hasVoice) {
    lastEnergyVoiceAt = now;
  }

  if (hasVoice || activeSpeechSamples > 0) {
    activeSpeechChunks.push(samples16k);
    activeSpeechSamples += samples16k.length;
  }

  let vadEmitted = false;
  if (vad) {
    vad.acceptWaveform(samples16k);
    while (!vad.isEmpty()) {
      let seg = null;
      try {
        // CRITICAL for Electron (V8 memory cage): pass false to disable external ArrayBuffers!
        seg = vad.front(false);
      } finally {
        vad.pop();
      }
      if (seg && seg.samples && seg.samples.length >= TARGET_RATE * 0.25) {
        const text = decodeWithParakeet(seg.samples);
        if (text) {
          vadEmitted = true;
          parentPort.postMessage({
            type: "transcript",
            text: paginateLongText(text, 22),
            isFinal: true,
            pass: "final",
            decodeMs: lastParakeetDecodeMs,
          });
          if (zipformerRecognizer && zipformerStream) {
            zipformerRecognizer.reset(zipformerStream);
            resetStreamingStabilizer();
          }
        }
      }
    }
  }

  if (vadEmitted) {
    activeSpeechChunks = [];
    activeSpeechSamples = 0;
    lastPreviewAt = now;
    return;
  }

  // Nonstop speech safeguard: split after 4.8s so fast dialogue never waits forever for silence
  if (activeSpeechSamples >= TARGET_RATE * 4.8) {
    flushParakeetFallbackBuffer(true);
    lastPreviewAt = now;
    return;
  }

  // Energy silence fallback (covers cases where Silero VAD stays quiet on noisy movie dialogue)
  if (activeSpeechSamples >= TARGET_RATE * 0.5 && now - lastEnergyVoiceAt >= 900) {
    flushParakeetFallbackBuffer(false);
    lastPreviewAt = now;
    return;
  }

  // In standalone Parakeet mode, emit live rolling preview while speaking
  // (fast ~0.95s cadence on GPU, adaptive ~1.6s cadence on CPU to stay responsive)
  if (mode === "parakeet" && activeSpeechSamples >= TARGET_RATE * 0.85) {
    const previewInterval = activeProvider === "cpu" ? Math.max(1500, lastParakeetDecodeMs * 2.2) : 900;
    if (now - lastPreviewAt >= previewInterval) {
      lastPreviewAt = now;
      const merged = concatFloat32(activeSpeechChunks, activeSpeechSamples);
      const preview = decodeWithParakeet(merged);
      if (preview) {
        parentPort.postMessage({
          type: "transcript",
          text: paginateLongText(preview, 18),
          isFinal: false,
          pass: "preview",
          decodeMs: lastParakeetDecodeMs,
        });
      }
    }
  }
}

parentPort.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  try {
    if (msg.type === "init") {
      await initEngine(msg.config);
    } else if (msg.type === "audio") {
      handleAudioFrame(msg.samples, msg.sampleRate, msg.sentAt);
    } else if (msg.type === "reset") {
      if (zipformerRecognizer && zipformerStream) {
        zipformerRecognizer.reset(zipformerStream);
      }
      if (vad && typeof vad.reset === "function") {
        vad.reset();
      }
      activeSpeechChunks = [];
      activeSpeechSamples = 0;
      resetStreamingStabilizer();
    }
  } catch (err) {
    parentPort.postMessage({
      type: "error",
      error: err && err.message ? err.message : String(err),
    });
  }
});
