"use strict";

const { parentPort, workerData } = require("worker_threads");
const fs = require("fs");
const path = require("path");

// High-accuracy English encoder-decoder (Moonshine Base int8) paired with Silero VAD
// plus an energy-aware continuous fallback so captions NEVER vanish during music,
// quiet dialogue, or nonstop fast speech without pauses.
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
const PREVIEW_MIN_SAMPLES = Math.round(TARGET_RATE * 0.85); // show live text quickly after 0.85s
const PREVIEW_STEP_SAMPLES = Math.round(TARGET_RATE * 0.95); // update every ~0.95s while speaking
const MAX_UTTERANCE_SAMPLES = Math.round(TARGET_RATE * 4.2); // force clean finalize at 4.2s nonstop speech
const PAUSE_FINALIZE_SAMPLES = Math.round(TARGET_RATE * 0.42); // 420ms low-energy pause finalizes phrase
const ACTIVE_RMS_THRESHOLD = 0.0015; // catches soft dialogue even when background music fools VAD
const PRE_ROLL_WINDOWS = 6; // ~192ms pre-roll so first syllable is never clipped

let sherpa = null;
let recognizer = null;
let vad = null;
let resampler = null;
let resamplerInputRate = 0;

let pending16k = new Float32Array(0);
let preRollRing = [];
let activeChunks = [];
let activeSamplesCount = 0;
let samplesSincePreview = 0;
let trailingQuietSamples = 0;
let utteranceId = 1;
let lastEmittedText = "";

function computeRms(float32) {
  let sum = 0;
  for (let i = 0; i < float32.length; i++) {
    const v = float32[i];
    sum += v * v;
  }
  return Math.sqrt(sum / (float32.length || 1));
}

function cleanTranscript(raw) {
  const clean = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  if (!/[a-zA-Z0-9]/.test(clean)) return "";
  // Filter common empty-noise single-character hallucinations
  if (/^(uh|um|hm|hmm|mm|ah)\.?$/i.test(clean)) return "";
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
  if (!recognizer || !samples16k || samples16k.length < TARGET_RATE * 0.25) {
    return "";
  }
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: TARGET_RATE, samples: samples16k });
  recognizer.decode(stream);
  const res = recognizer.getResult(stream);
  return cleanTranscript(res && res.text ? res.text : "");
}

function resetUtteranceState(keepTailWindow) {
  if (keepTailWindow && activeChunks.length > 0) {
    // Keep last ~160ms as overlap when force-splitting nonstop speech so words aren't chopped
    const tail = activeChunks.slice(-5);
    activeChunks = [];
    activeSamplesCount = 0;
    preRollRing = tail;
  } else {
    activeChunks = [];
    activeSamplesCount = 0;
    preRollRing = [];
  }
  samplesSincePreview = 0;
  trailingQuietSamples = 0;
  lastEmittedText = "";
  utteranceId += 1;
}

function resetAll() {
  pending16k = new Float32Array(0);
  resetUtteranceState(false);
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

async function initRecognizer() {
  if (recognizer && vad) {
    parentPort.postMessage({ type: "ready" });
    return;
  }

  try {
    sherpa = require("sherpa-onnx-node");
    if (typeof sherpa.setExternalBufferEnabled === "function") {
      sherpa.setExternalBufferEnabled(false);
    }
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
        threshold: 0.28,
        minSilenceDuration: 0.30,
        minSpeechDuration: 0.20,
        maxSpeechDuration: 4.2,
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
      // 2 threads cuts per-decode latency ~30% on laptops while staying light on CPU
      numThreads: 2,
      provider: "cpu",
      debug: 0,
    },
  });

  resetAll();

  parentPort.postMessage({
    type: "progress",
    status: "ready",
    progress: 100,
    message: "Moonshine HD Live Audio ready",
  });
  parentPort.postMessage({ type: "ready" });
}

function resampleJsFallback(samples, srcRate, dstRate) {
  const ratio = srcRate / dstRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  if (Math.abs(ratio - Math.round(ratio)) < 0.001) {
    // Exact integer decimation (e.g. 48kHz -> 16kHz = 3:1) with box anti-aliasing filter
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
    if (!resampler || resamplerInputRate !== rate) {
      resampler = new sherpa.LinearResampler(rate, TARGET_RATE);
      resamplerInputRate = rate;
    }
    return resampler.resample(float32);
  } catch (_) {
    // Fallback if Electron V8 memory cage rejects external buffers in native resampler
    resampler = null;
    resamplerInputRate = 0;
    return resampleJsFallback(float32, rate, TARGET_RATE);
  }
}

function flushActiveUtterance(keepTailOverlap) {
  if (activeSamplesCount < TARGET_RATE * 0.3) {
    resetUtteranceState(false);
    return false;
  }
  const audio = concatFloat32(activeChunks, activeSamplesCount);
  const text = decodeSamples(audio);
  let emitted = false;
  if (text) {
    parentPort.postMessage({
      type: "transcript",
      text,
      isFinal: true,
      utteranceId,
    });
    emitted = true;
  }
  resetUtteranceState(Boolean(keepTailOverlap));
  return emitted;
}

function handleAudioFrame(samples, sampleRate, sentAt) {
  if (!recognizer || !vad || !samples || samples.length === 0) return;

  const lagMs = sentAt ? Date.now() - sentAt : 0;
  // If worker ever falls >3.5s behind on a busy laptop, drop stale queued frames & jump back to live
  if (lagMs > 3500) {
    resetAll();
    return;
  }
  const skipPreviewForCatchup = lagMs > 850;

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
    const rms = computeRms(win);
    const isActive = vad.isDetected() || rms >= ACTIVE_RMS_THRESHOLD;

    const copy = new Float32Array(VAD_WINDOW);
    copy.set(win);

    if (isActive) {
      if (activeSamplesCount === 0 && preRollRing.length > 0) {
        for (const pre of preRollRing) {
          activeChunks.push(pre);
          activeSamplesCount += pre.length;
        }
        preRollRing = [];
      }
      activeChunks.push(copy);
      activeSamplesCount += VAD_WINDOW;
      samplesSincePreview += VAD_WINDOW;
      trailingQuietSamples = 0;
    } else if (activeSamplesCount > 0) {
      // Keep brief intra-word pauses inside the active utterance
      activeChunks.push(copy);
      activeSamplesCount += VAD_WINDOW;
      trailingQuietSamples += VAD_WINDOW;
    } else {
      // Idle pre-roll ring buffer so onset syllable is always captured
      preRollRing.push(copy);
      if (preRollRing.length > PRE_ROLL_WINDOWS) {
        preRollRing.shift();
      }
    }

    // 1. Prefer Silero VAD's clean natural-pause segments whenever available
    let vadEmitted = false;
    while (!vad.isEmpty()) {
      let seg = null;
      try {
        // CRITICAL for Electron (V8 memory cage): pass false to disable external ArrayBuffers!
        seg = vad.front(false);
      } finally {
        vad.pop();
      }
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
          vadEmitted = true;
        }
      }
    }
    if (vadEmitted) {
      resetUtteranceState(false);
      continue;
    }

    // 2. Fallback pause finalizer (if VAD missed a quiet phrase over music/room noise)
    if (activeSamplesCount >= TARGET_RATE * 0.45 && trailingQuietSamples >= PAUSE_FINALIZE_SAMPLES) {
      if (flushActiveUtterance(false)) {
        emittedFinal = true;
      }
      try {
        vad.reset();
      } catch (_) {}
      continue;
    }

    // 3. Cap continuous nonstop speech at ~4.2s so subtitles flow cleanly without vanishing
    if (activeSamplesCount >= MAX_UTTERANCE_SAMPLES) {
      if (flushActiveUtterance(true)) {
        emittedFinal = true;
      }
      try {
        vad.reset();
      } catch (_) {}
    }
  }

  pending16k = merged.slice(pos);

  // 4. Emit responsive live previews every ~0.95s while an utterance is building (skip if catching up)
  if (
    !emittedFinal &&
    !skipPreviewForCatchup &&
    activeSamplesCount >= PREVIEW_MIN_SAMPLES &&
    samplesSincePreview >= PREVIEW_STEP_SAMPLES
  ) {
    samplesSincePreview = 0;
    const previewAudio = concatFloat32(activeChunks, activeSamplesCount);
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
      handleAudioFrame(msg.samples, msg.sampleRate, msg.sentAt);
    } else if (msg.type === "flush") {
      if (vad) {
        try {
          vad.flush();
          while (!vad.isEmpty()) {
            let seg = null;
            try {
              seg = vad.front(false);
            } finally {
              vad.pop();
            }
            if (seg && seg.samples && seg.samples.length >= TARGET_RATE * 0.25) {
              const text = decodeSamples(seg.samples);
              if (text) {
                parentPort.postMessage({
                  type: "transcript",
                  text,
                  isFinal: true,
                  utteranceId,
                });
              }
            }
          }
        } catch (_) {}
      }
      if (activeSamplesCount >= TARGET_RATE * 0.35) {
        flushActiveUtterance(false);
      } else {
        resetUtteranceState(false);
      }
    } else if (msg.type === "reset") {
      resetAll();
    }
  } catch (err) {
    parentPort.postMessage({
      type: "error",
      error: err && err.message ? err.message : String(err),
    });
  }
});
