"use strict";

const { parentPort, workerData } = require("worker_threads");
const fs = require("fs");
const path = require("path");

// High-accuracy offline English encoder-decoder (Moonshine Base int8, trained on 200k+ hrs speech)
// paired with Silero VAD for natural pause segmentation & low-latency live previews.
const MOONSHINE_BASE_URL =
  "https://huggingface.co/csukuangfj/sherpa-onnx-moonshine-base-en-int8/resolve/main";
const SILERO_VAD_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx";

const MODEL_FILES = [
  { name: "silero_vad.onnx", url: SILERO_VAD_URL, expectedMb: 0.6 },
  { name: "preprocess.onnx", url: `${MOONSHINE_BASE_URL}/preprocess.onnx`, expectedMb: 13.4 },
  { name: "encode.int8.onnx", url: `${MOONSHINE_BASE_URL}/encode.int8.onnx`, expectedMb: 48.0 },
  {
    name: "uncached_decode.int8.onnx",
    url: `${MOONSHINE_BASE_URL}/uncached_decode.int8.onnx`,
    expectedMb: 116.5,
  },
  {
    name: "cached_decode.int8.onnx",
    url: `${MOONSHINE_BASE_URL}/cached_decode.int8.onnx`,
    expectedMb: 95.4,
  },
  { name: "tokens.txt", url: `${MOONSHINE_BASE_URL}/tokens.txt`, expectedMb: 0.4 },
];

const MODEL_DIR =
  (workerData && workerData.modelDir) ||
  path.join(
    process.env.HOME || process.env.USERPROFILE || ".",
    ".deutschstream",
    "models",
    "moonshine-base-en-int8"
  );

const TARGET_RATE = 16000;
const VAD_WINDOW = 512; // 32ms at 16kHz
const PREVIEW_MIN_SAMPLES = TARGET_RATE * 1.1; // first live preview after 1.1s of active speech
const PREVIEW_STEP_SAMPLES = TARGET_RATE * 1.15; // refresh preview every ~1.15s while speaking
const MAX_LIVE_SAMPLES = TARGET_RATE * 5.0; // cap preview buffer so decode stays fast (<450ms)

let sherpa = null;
let recognizer = null;
let vad = null;
let resampler = null;
let resamplerInputRate = 0;

let pending16k = new Float32Array(0);
let liveChunks = [];
let liveSamplesCount = 0;
let samplesSincePreview = 0;
let utteranceId = 1;
let lastEmittedText = "";

function cleanTranscript(raw) {
  const clean = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  // Ignore stray punctuation-only artifacts
  if (!/[a-zA-Z0-9]/.test(clean)) return "";
  return clean;
}

function concatFloat32(chunks, totalLength) {
  const out = new Float32Array(totalLength);
  let offset = 0;
  for (const ch of chunks) {
    out.set(ch, offset);
    offset += ch.length;
  }
  return out;
}

function decodeSamples(samples16k) {
  if (!recognizer || !samples16k || samples16k.length < TARGET_RATE * 0.2) {
    return "";
  }
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: TARGET_RATE, samples: samples16k });
  recognizer.decode(stream);
  const res = recognizer.getResult(stream);
  return cleanTranscript(res && res.text ? res.text : "");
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

async function ensureModelDownloaded() {
  if (!fs.existsSync(MODEL_DIR)) {
    fs.mkdirSync(MODEL_DIR, { recursive: true });
  }

  for (let i = 0; i < MODEL_FILES.length; i++) {
    const file = MODEL_FILES[i];
    const dest = path.join(MODEL_DIR, file.name);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 100) {
      continue;
    }

    parentPort.postMessage({
      type: "progress",
      status: "downloading",
      file: file.name,
      progress: 0,
      message: `Downloading Moonshine HD model (${i + 1}/${MODEL_FILES.length}): ${file.name}...`,
    });

    let lastReported = -1;
    await downloadFile(file.url, dest, (pct) => {
      if (pct > lastReported && (pct >= lastReported + 5 || pct === 100)) {
        lastReported = pct;
        parentPort.postMessage({
          type: "progress",
          status: "downloading",
          file: file.name,
          progress: pct,
          message: `Downloading Moonshine HD (${i + 1}/${MODEL_FILES.length}) — ${pct}%`,
        });
      }
    });
  }
}

function resetBuffers() {
  pending16k = new Float32Array(0);
  liveChunks = [];
  liveSamplesCount = 0;
  samplesSincePreview = 0;
  lastEmittedText = "";
  utteranceId += 1;
  if (vad) {
    try {
      vad.reset();
    } catch (_) {}
  }
  if (resampler) {
    try {
      resampler.reset();
    } catch (_) {}
  }
}

async function initRecognizer() {
  if (recognizer && vad) {
    parentPort.postMessage({ type: "ready" });
    return;
  }

  try {
    sherpa = require("sherpa-onnx-node");
  } catch (err) {
    throw new Error(
      'Missing "sherpa-onnx-node". Run "npm install" inside desktop/ and restart.'
    );
  }

  await ensureModelDownloaded();

  parentPort.postMessage({
    type: "progress",
    status: "loading",
    progress: 95,
    message: "Loading Moonshine HD + Silero VAD engine...",
  });

  vad = new sherpa.Vad(
    {
      sileroVad: {
        model: path.join(MODEL_DIR, "silero_vad.onnx"),
        threshold: 0.42,
        minSilenceDuration: 0.32,
        minSpeechDuration: 0.25,
        maxSpeechDuration: 4.5,
        windowSize: VAD_WINDOW,
      },
      sampleRate: TARGET_RATE,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
    30
  );

  recognizer = new sherpa.OfflineRecognizer({
    featConfig: {
      sampleRate: TARGET_RATE,
      featureDim: 80,
    },
    modelConfig: {
      moonshine: {
        preprocessor: path.join(MODEL_DIR, "preprocess.onnx"),
        encoder: path.join(MODEL_DIR, "encode.int8.onnx"),
        uncachedDecoder: path.join(MODEL_DIR, "uncached_decode.int8.onnx"),
        cachedDecoder: path.join(MODEL_DIR, "cached_decode.int8.onnx"),
      },
      tokens: path.join(MODEL_DIR, "tokens.txt"),
      // Single thread keeps CPU <10% (~10x faster than real-time on Moonshine Base int8)
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
  });

  resetBuffers();

  parentPort.postMessage({
    type: "progress",
    status: "ready",
    progress: 100,
    message: "Moonshine HD Live Audio ready",
  });
  parentPort.postMessage({ type: "ready" });
}

function resampleTo16k(samples, sampleRate) {
  const rate = Number(sampleRate) > 0 ? Math.round(Number(sampleRate)) : TARGET_RATE;
  const float32 = samples instanceof Float32Array ? samples : new Float32Array(samples);
  if (rate === TARGET_RATE) return float32;

  if (!resampler || resamplerInputRate !== rate) {
    resampler = new sherpa.LinearResampler(rate, TARGET_RATE);
    resamplerInputRate = rate;
  }
  return resampler.resample(float32);
}

function handleAudioFrame(samples, sampleRate) {
  if (!recognizer || !vad || !samples || samples.length === 0) return;

  const chunk16 = resampleTo16k(samples, sampleRate);
  if (!chunk16 || chunk16.length === 0) return;

  const merged = new Float32Array(pending16k.length + chunk16.length);
  merged.set(pending16k);
  merged.set(chunk16, pending16k.length);

  let pos = 0;
  let emittedFinal = false;

  while (pos + VAD_WINDOW <= merged.length) {
    const win = merged.subarray(pos, pos + VAD_WINDOW);
    pos += VAD_WINDOW;

    vad.acceptWaveform(win);

    if (vad.isDetected()) {
      const copy = new Float32Array(VAD_WINDOW);
      copy.set(win);
      liveChunks.push(copy);
      liveSamplesCount += VAD_WINDOW;
      samplesSincePreview += VAD_WINDOW;

      // Trim oldest live preview window if speech runs very long without a pause
      while (liveSamplesCount > MAX_LIVE_SAMPLES && liveChunks.length > 1) {
        const dropped = liveChunks.shift();
        liveSamplesCount -= dropped.length;
      }
    }

    // Check if Silero VAD finalized a complete natural speech phrase
    while (!vad.isEmpty()) {
      const seg = vad.front();
      vad.pop();
      if (seg && seg.samples && seg.samples.length >= TARGET_RATE * 0.25) {
        const text = decodeSamples(seg.samples);
        if (text) {
          parentPort.postMessage({
            type: "transcript",
            text,
            isFinal: true,
            utteranceId,
          });
          emittedFinal = true;
        }
      }
      liveChunks = [];
      liveSamplesCount = 0;
      samplesSincePreview = 0;
      lastEmittedText = "";
      utteranceId += 1;
    }
  }

  pending16k = merged.slice(pos);

  // If the speaker is still mid-sentence without a pause, emit a crisp low-latency preview
  if (
    !emittedFinal &&
    vad.isDetected() &&
    liveSamplesCount >= PREVIEW_MIN_SAMPLES &&
    samplesSincePreview >= PREVIEW_STEP_SAMPLES
  ) {
    samplesSincePreview = 0;
    const previewAudio = concatFloat32(liveChunks, liveSamplesCount);
    const previewText = decodeSamples(previewAudio);
    if (previewText && previewText !== lastEmittedText) {
      lastEmittedText = previewText;
      parentPort.postMessage({
        type: "transcript",
        text: previewText,
        isFinal: false,
        utteranceId,
      });
    }
  }
}

parentPort.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  try {
    if (msg.type === "init") {
      await initRecognizer();
    } else if (msg.type === "audio") {
      handleAudioFrame(msg.samples, msg.sampleRate);
    } else if (msg.type === "reset") {
      resetBuffers();
    }
  } catch (err) {
    parentPort.postMessage({
      type: "error",
      error: err && err.message ? err.message : String(err),
    });
  }
});
