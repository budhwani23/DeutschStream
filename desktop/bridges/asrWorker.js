"use strict";

const { parentPort, workerData } = require("worker_threads");
const fs = require("fs");
const path = require("path");

// Flagship streaming English model trained on 10,000+ hours of GigaSpeech (YouTube/podcasts/movies) + LibriSpeech
const MODEL_BASE_URL =
  "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-2023-06-26/resolve/main";

const MODEL_FILES = [
  { name: "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx", expectedMb: 67.8 },
  { name: "decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx", expectedMb: 1.3 },
  { name: "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx", expectedMb: 0.3 },
  { name: "tokens.txt", expectedMb: 0.01 },
];

const MODEL_DIR =
  (workerData && workerData.modelDir) ||
  path.join(
    process.env.HOME || process.env.USERPROFILE || ".",
    ".deutschstream",
    "models",
    "zipformer-en-2023-06-26"
  );

let recognizer = null;
let stream = null;
let lastText = "";

function formatAsrText(raw) {
  const clean = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";

  const lower = clean.toLowerCase();
  return lower
    .replace(/(^|[.!?]\s+)([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase())
    .replace(/\bi\b/g, "I")
    .replace(/\bi'([a-z]+)/g, "I'$1");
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
      message: `Downloading HD speech model (${i + 1}/${MODEL_FILES.length}): ${file.name}...`,
    });

    let lastReported = -1;
    await downloadFile(`${MODEL_BASE_URL}/${file.name}`, dest, (pct) => {
      if (pct > lastReported && (pct >= lastReported + 5 || pct === 100)) {
        lastReported = pct;
        parentPort.postMessage({
          type: "progress",
          status: "downloading",
          file: file.name,
          progress: pct,
          message: `Downloading HD speech model (${pct}%)...`,
        });
      }
    });
  }
}

async function initRecognizer() {
  if (recognizer && stream) {
    parentPort.postMessage({ type: "ready" });
    return;
  }

  let sherpa;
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
    message: "Loading HD streaming Zipformer engine...",
  });

  recognizer = new sherpa.OnlineRecognizer({
    featConfig: {
      sampleRate: 16000,
      featureDim: 80,
    },
    modelConfig: {
      transducer: {
        encoder: path.join(MODEL_DIR, "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx"),
        decoder: path.join(MODEL_DIR, "decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx"),
        joiner: path.join(MODEL_DIR, "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx"),
      },
      tokens: path.join(MODEL_DIR, "tokens.txt"),
      // Single thread avoids ONNX Runtime multi-thread spin-wait CPU overhead
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
    decodingMethod: "modified_beam_search",
    maxActivePaths: 4,
    enableEndpoint: 1,
    rule1MinTrailingSilence: 1.8,
    rule2MinTrailingSilence: 0.65,
    rule3MinUtteranceLength: 20,
  });

  stream = recognizer.createStream();
  lastText = "";

  parentPort.postMessage({
    type: "progress",
    status: "ready",
    progress: 100,
    message: "HD Streaming Live Audio ready",
  });
  parentPort.postMessage({ type: "ready" });
}

function handleAudioFrame(samples, sampleRate) {
  if (!recognizer || !stream || !samples || samples.length === 0) return;

  const rate = Number(sampleRate) > 0 ? Number(sampleRate) : 16000;
  const float32 = samples instanceof Float32Array ? samples : new Float32Array(samples);
  // Sherpa-ONNX natively resamples from the OS sample rate (e.g. 48kHz WASAPI) in C++
  stream.acceptWaveform({ sampleRate: rate, samples: float32 });

  while (recognizer.isReady(stream)) {
    recognizer.decode(stream);
  }

  const res = recognizer.getResult(stream);
  const fullFormatted = formatAsrText(res && res.text ? res.text : "");
  const isEndpoint = recognizer.isEndpoint(stream);

  // Never reset the acoustic stream mid-word on an arbitrary word count!
  // Instead, paginate long continuous speech (>14 words without a pause) for display
  // while keeping full acoustic & language-model context intact until a real pause (isEndpoint).
  let displayText = fullFormatted;
  if (fullFormatted) {
    const words = fullFormatted.split(" ");
    if (words.length > 14) {
      const pageStart = Math.floor((words.length - 1) / 14) * 14;
      displayText = words.slice(pageStart).join(" ");
    }
  }

  if (displayText && displayText !== lastText) {
    lastText = displayText;
    parentPort.postMessage({
      type: "transcript",
      text: displayText,
      isFinal: isEndpoint,
    });
  } else if (isEndpoint && lastText) {
    parentPort.postMessage({
      type: "transcript",
      text: lastText,
      isFinal: true,
    });
  }

  if (isEndpoint) {
    recognizer.reset(stream);
    lastText = "";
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
      if (recognizer && stream) {
        recognizer.reset(stream);
      }
      lastText = "";
    }
  } catch (err) {
    parentPort.postMessage({
      type: "error",
      error: err && err.message ? err.message : String(err),
    });
  }
});
