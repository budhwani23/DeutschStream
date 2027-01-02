"use strict";

/**
 * DeutschStream VLC-Pro Media Player — Rigorous Automated Backend & Integration Test Suite
 *
 * Runs in a 100% isolated temporary data directory (DEUTSCHSTREAM_DATA_DIR) so your real
 * ~/.deutschstream vocabulary, settings, playback history, and subtitle cache are never modified.
 *
 * Usage:
 *   node desktop/tests/test-suite.js
 *   (or `npm test` inside desktop/)
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const vm = require("vm");
const { execFileSync } = require("child_process");

const DESKTOP_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(DESKTOP_DIR, "..");
const EXT_DIR = path.join(REPO_ROOT, "extension");

// Isolate all persistent storage BEFORE requiring any desktop modules!
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ds-player-test-"));
const TMP_DATA = path.join(TMP_ROOT, "data");
const TMP_MEDIA = path.join(TMP_ROOT, "media");
fs.mkdirSync(TMP_DATA, { recursive: true });
fs.mkdirSync(TMP_MEDIA, { recursive: true });
process.env.DEUTSCHSTREAM_DATA_DIR = TMP_DATA;

const localStore = require(path.join(DESKTOP_DIR, "store/localStore"));
const {
  getFfmpegPath,
  parseFfmpegProbeOutput,
  probeMediaInfo,
  extractSubtitleTrackByIndex,
  extractAudioChunkPcm16k,
} = require(path.join(DESKTOP_DIR, "player/ffmpegUtil"));
const { LocalMediaServer, PASSTHROUGH_VIDEO_CODECS } = require(path.join(DESKTOP_DIR, "player/mediaServer"));
const germanTts = require(path.join(DESKTOP_DIR, "player/germanTts"));
const ttsEngine = require(path.join(DESKTOP_DIR, "engine/ttsEngine"));
const scriptBridge = require(path.join(DESKTOP_DIR, "engine/scriptBridge"));
const langRegistry = require(path.join(DESKTOP_DIR, "engine/languageRegistry"));
const conceptHub = require(path.join(DESKTOP_DIR, "engine/conceptHub"));
const { MultiReplacerEngine } = require(path.join(DESKTOP_DIR, "engine/multiReplacer"));
const { loadLanguagePack } = require(path.join(DESKTOP_DIR, "engine/packLoader"));
const contextAligner = require(path.join(DESKTOP_DIR, "engine/contextAligner"));
const packBuilder = require(path.join(DESKTOP_DIR, "tools/build-lang-pack"));
const lookaheadWorker = require(path.join(DESKTOP_DIR, "player/lookaheadWorker"));
const subtitleCache = require(path.join(DESKTOP_DIR, "player/subtitleCache"));
const playbackHistory = require(path.join(DESKTOP_DIR, "player/playbackHistory"));
const { AutoSubtitleExtractor, fileUriToPath } = require(path.join(DESKTOP_DIR, "bridges/subtitleExtractor"));
const { LocalSyncServer } = require(path.join(DESKTOP_DIR, "syncServer"));

// ============================================================================
// Lightweight Structured Test Harness
// ============================================================================
const results = [];
let currentSuite = "";

function suite(name) {
  currentSuite = name;
  console.log(`\n\x1b[1m[${name}]\x1b[0m`);
}

async function test(name, fn) {
  const start = Date.now();
  try {
    await fn();
    const ms = Date.now() - start;
    results.push({ suite: currentSuite, name, ok: true, ms });
    console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${ms}ms)\x1b[0m`);
  } catch (err) {
    const ms = Date.now() - start;
    results.push({ suite: currentSuite, name, ok: false, ms, err });
    console.error(`  \x1b[31m✗\x1b[0m ${name} \x1b[90m(${ms}ms)\x1b[0m`);
    console.error(`    ${err && err.stack ? err.stack.split("\n").slice(0, 4).join("\n    ") : err}`);
  }
}

function httpRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: options.method || "GET",
        headers: options.headers || {},
      },
      (res) => {
        const chunks = [];
        let total = 0;
        const maxBytes = options.maxBytes || Infinity;
        res.on("data", (chunk) => {
          chunks.push(chunk);
          total += chunk.length;
          if (total >= maxBytes) {
            req.destroy();
            resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
          }
        });
        res.on("end", () => {
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
        });
        res.on("error", () => {
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
        });
      }
    );
    req.on("error", (err) => {
      if (err.code === "ECONNRESET" && options.maxBytes) return;
      reject(err);
    });
    if (options.body) req.write(options.body);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ============================================================================
// Synthetic Media Fixture Generator (using bundled ffmpeg-static)
// ============================================================================
function buildFixtures() {
  const ffmpeg = getFfmpegPath();
  assert.ok(fs.existsSync(ffmpeg), `Bundled ffmpeg binary missing at ${ffmpeg}`);

  const engSrt = path.join(TMP_MEDIA, "eng.srt");
  const deuSrt = path.join(TMP_MEDIA, "deu.srt");
  const chaptersTxt = path.join(TMP_MEDIA, "chapters.txt");

  fs.writeFileSync(
    engSrt,
    [
      "1",
      "00:00:00,200 --> 00:00:02,200",
      "Today we make an important decision about the house and the book.",
      "",
      "2",
      "00:00:02,300 --> 00:00:04,200",
      "The morning sun shines over the city and the quiet water.",
      "",
      "3",
      "00:00:04,300 --> 00:00:06,000",
      "Every friend has time to learn a new language together.",
      "",
    ].join("\n"),
    "utf8"
  );

  fs.writeFileSync(
    deuSrt,
    [
      "1",
      "00:00:00,200 --> 00:00:02,200",
      "Heute treffen wir eine wichtige Entscheidung.",
      "",
      "2",
      "00:00:02,300 --> 00:00:04,200",
      "Die Morgensonne scheint ueber der Stadt.",
      "",
    ].join("\n"),
    "utf8"
  );

  fs.writeFileSync(
    chaptersTxt,
    [
      ";FFMETADATA1",
      "[CHAPTER]",
      "TIMEBASE=1/1000",
      "START=0",
      "END=2200",
      "title=Intro: Berlin Morning",
      "[CHAPTER]",
      "TIMEBASE=1/1000",
      "START=2200",
      "END=4200",
      "title=Act II: The Decision",
      "[CHAPTER]",
      "TIMEBASE=1/1000",
      "START=4200",
      "END=6500",
      "title=Finale: Quiet Water",
      "",
    ].join("\n"),
    "utf8"
  );

  const ep1Mkv = path.join(TMP_MEDIA, "Show_Ep1_Pilot.mkv");
  const ep2Mp4 = path.join(TMP_MEDIA, "Show_Ep2_Next.mp4");
  const ep10Mp4 = path.join(TMP_MEDIA, "Show_Ep10_Finale.mp4");
  const silentMp4 = path.join(TMP_MEDIA, "Silent_VideoOnly.mp4");
  const corruptFile = path.join(TMP_MEDIA, "Corrupt_Truncated.mkv");

  // Multi-track MKV: H.264 + 2 audio tracks (eng 440Hz, deu 660Hz) + 2 text subs + 3 chapters
  execFileSync(
    ffmpeg,
    [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=#141a26:s=640x360:r=24:d=6.5",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=6.5",
      "-f", "lavfi", "-i", "sine=frequency=660:duration=6.5",
      "-i", engSrt,
      "-i", deuSrt,
      "-i", chaptersTxt,
      "-map", "0:v:0",
      "-map", "1:a:0",
      "-map", "2:a:0",
      "-map", "3:s:0",
      "-map", "4:s:0",
      "-map_metadata", "5",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "96k",
      "-c:s", "srt",
      "-metadata:s:a:0", "language=eng", "-metadata:s:a:0", "title=English Original",
      "-metadata:s:a:1", "language=deu", "-metadata:s:a:1", "title=German Dub",
      "-metadata:s:s:0", "language=eng", "-metadata:s:s:0", "title=English Full",
      "-metadata:s:s:1", "language=deu", "-metadata:s:s:1", "title=Deutsch",
      "-t", "6.5",
      ep1Mkv,
    ],
    { stdio: "inherit" }
  );

  // Standard MP4 + sibling .en.srt
  execFileSync(
    ffmpeg,
    [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=#1a202c:s=640x360:r=24:d=4",
      "-f", "lavfi", "-i", "sine=frequency=330:duration=4",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "96k",
      "-movflags", "+faststart",
      ep2Mp4,
    ],
    { stdio: "inherit" }
  );
  fs.copyFileSync(engSrt, path.join(TMP_MEDIA, "Show_Ep2_Next.en.srt"));

  // Ep10 to verify natural sorting (Ep1, Ep2, Ep10 — NOT Ep1, Ep10, Ep2)
  fs.copyFileSync(ep2Mp4, ep10Mp4);

  // Video-only MP4 (no audio stream, no subtitles)
  execFileSync(
    ffmpeg,
    [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=black:s=320x180:r=15:d=2",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      silentMp4,
    ],
    { stdio: "inherit" }
  );

  // Corrupt / non-media file
  fs.writeFileSync(corruptFile, Buffer.from("NOT_A_REAL_MKV_FILE_0000123456"));

  return { ep1Mkv, ep2Mp4, ep10Mp4, silentMp4, corruptFile, engSrt };
}

// ============================================================================
// Main Test Runner
// ============================================================================
async function main() {
  console.log("=================================================================");
  console.log(" DeutschStream VLC-Pro Media Player — Rigorous Test Suite");
  console.log("=================================================================");
  console.log(`Isolated data dir: ${TMP_DATA}`);

  const fixtures = buildFixtures();

  // --------------------------------------------------------------------------
  // SUITE 1: Static Integrity, DOM ID Wiring & IPC Contract Validation
  // --------------------------------------------------------------------------
  suite("1. Static Integrity, DOM & IPC Contracts");

  await test("All desktop JS files pass strict syntax check (node --check)", () => {
    const files = [
      "main.js",
      "preload.js",
      "syncServer.js",
      "store/localStore.js",
      "bridges/subtitleExtractor.js",
      "player/ffmpegUtil.js",
      "player/germanTts.js",
      "engine/scriptBridge.js",
      "engine/languageRegistry.js",
      "engine/conceptHub.js",
      "engine/ttsEngine.js",
      "engine/multiReplacer.js",
      "engine/packLoader.js",
      "engine/contextAligner.js",
      "tools/build-lang-pack.js",
      "tools/build-concepts.js",
      "player/mediaServer.js",
      "player/subtitleCache.js",
      "player/playbackHistory.js",
      "player/lookaheadWorker.js",
      "player/lookaheadTranscriber.js",
      "player/player.js",
    ];
    for (const rel of files) {
      execFileSync(process.execPath, ["--check", path.join(DESKTOP_DIR, rel)]);
    }
  });

  await test("player.html has zero duplicate IDs and all referenced local assets exist", () => {
    const htmlPath = path.join(DESKTOP_DIR, "player/player.html");
    const html = fs.readFileSync(htmlPath, "utf8");

    const idMatches = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    const seen = new Set();
    const dupes = [];
    for (const id of idMatches) {
      if (seen.has(id)) dupes.push(id);
      seen.add(id);
    }
    assert.deepStrictEqual(dupes, [], `Duplicate IDs in player.html: ${dupes.join(", ")}`);

    const assetRefs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
    for (const ref of assetRefs) {
      if (/^https?:\/\//i.test(ref)) continue;
      const abs = path.resolve(path.dirname(htmlPath), ref);
      assert.ok(fs.existsSync(abs), `Missing asset referenced by player.html: ${ref}`);
    }
  });

  await test("Every document.getElementById() in player.js matches an ID in player.html", () => {
    const html = fs.readFileSync(path.join(DESKTOP_DIR, "player/player.html"), "utf8");
    const js = fs.readFileSync(path.join(DESKTOP_DIR, "player/player.js"), "utf8");
    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const jsIds = [...js.matchAll(/document\.getElementById\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
    const missing = jsIds.filter((id) => !htmlIds.has(id));
    assert.deepStrictEqual(missing, [], `player.js queries missing DOM IDs: ${missing.join(", ")}`);
  });

  await test("Every IPC invoke channel in preload.js has a matching ipcMain.handle() in main.js", () => {
    const preload = fs.readFileSync(path.join(DESKTOP_DIR, "preload.js"), "utf8");
    const mainJs = fs.readFileSync(path.join(DESKTOP_DIR, "main.js"), "utf8");
    const invoked = [...preload.matchAll(/ipcRenderer\.invoke\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
    const handled = new Set([...mainJs.matchAll(/ipcMain\.handle\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
    const unhandled = invoked.filter((ch) => !handled.has(ch));
    assert.deepStrictEqual(unhandled, [], `Unhandled IPC invoke channels: ${unhandled.join(", ")}`);
  });

  // --------------------------------------------------------------------------
  // SUITE 2: FFmpeg Probing, Codec Matrix, Multi-Track Subs & PCM Extraction
  // --------------------------------------------------------------------------
  suite("2. FFmpeg Probing, Multi-Track Subs & PCM Extraction");

  await test("probeMediaInfo parses multi-track MKV (video, 2 audio, 2 subs, 3 chapters)", async () => {
    const info = await probeMediaInfo(fixtures.ep1Mkv);
    assert.strictEqual(info.videoCodec, "h264");
    assert.strictEqual(info.needsRemux, true, "MKV must set needsRemux=true");
    assert.ok(info.duration >= 6.0 && info.duration <= 7.5, `Unexpected duration: ${info.duration}`);
    assert.strictEqual(info.audioTracks.length, 2);
    assert.strictEqual(info.audioTracks[0].language, "eng");
    assert.strictEqual(info.audioTracks[0].title, "English Original");
    assert.strictEqual(info.audioTracks[1].language, "deu");
    assert.strictEqual(info.audioTracks[1].title, "German Dub");
    assert.strictEqual(info.subtitleTracks.length, 2);
    assert.strictEqual(info.subtitleTracks[0].isBitmap, false);
    assert.strictEqual(info.hasTextSubtitles, true);
    assert.strictEqual(info.chapters.length, 3);
    assert.strictEqual(info.chapters[0].title, "Intro: Berlin Morning");
    assert.strictEqual(info.chapters[1].title, "Act II: The Decision");
  });

  await test("probeMediaInfo detects native MP4 requires no remux (needsRemux=false)", async () => {
    const info = await probeMediaInfo(fixtures.ep2Mp4);
    assert.strictEqual(info.videoCodec, "h264");
    assert.strictEqual(info.needsRemux, false, "H.264/AAC MP4 should stream natively without remux");
    assert.strictEqual(info.audioTracks.length, 1);
  });

  await test("probeMediaInfo handles corrupt and nonexistent files gracefully", async () => {
    const bad = await probeMediaInfo(fixtures.corruptFile);
    assert.strictEqual(bad.duration, 0);
    assert.deepStrictEqual(bad.audioTracks, []);
    const missing = await probeMediaInfo(path.join(TMP_MEDIA, "does-not-exist.mkv"));
    assert.strictEqual(missing.duration, 0);
  });

  await test("parseFfmpegProbeOutput handles 4K HEVC, Blu-ray PGS, DVD VobSub & legacy AVI", () => {
    const blurayStderr = [
      "  Duration: 02:11:04.25, start: 0.000000, bitrate: 24000 kb/s",
      "  Chapter #0:0: start 0.000000, end 420.500000",
      "    Metadata:",
      "      title           : Chapter 1: Arrival",
      "  Stream #0:0(eng): Video: hevc (Main 10), yuv420p10le, 3840x2160",
      "  Stream #0:1(eng): Audio: dts (DTS-HD MA), 48000 Hz, 5.1(side)",
      "    Metadata:",
      "      title           : English DTS-HD 5.1",
      "  Stream #0:2(eng): Subtitle: hdmv_pgs_subtitle",
      "  Stream #0:3(spa): Subtitle: dvd_subtitle",
    ].join("\n");
    const br = parseFfmpegProbeOutput(blurayStderr, "movie.mkv");
    assert.strictEqual(br.videoCodec, "hevc");
    assert.ok(PASSTHROUGH_VIDEO_CODECS.has(br.videoCodec));
    assert.strictEqual(br.audioTracks[0].channels, "5.1");
    assert.strictEqual(br.hasSubtitles, true);
    assert.strictEqual(br.hasTextSubtitles, false, "Bitmap-only MKV must set hasTextSubtitles=false");
    assert.strictEqual(br.subtitleTracks[0].isBitmap, true);
    assert.strictEqual(br.subtitleTracks[1].isBitmap, true);
    assert.strictEqual(br.chapters[0].title, "Chapter 1: Arrival");

    const aviStderr = [
      "  Duration: 00:45:00.00",
      "  Stream #0:0: Video: mpeg4 (Advanced Simple Profile), yuv420p, 720x480",
      "  Stream #0:1: Audio: mp3, 44100 Hz, stereo",
    ].join("\n");
    const avi = parseFfmpegProbeOutput(aviStderr, "old.avi");
    assert.strictEqual(avi.videoCodec, "mpeg4");
    assert.strictEqual(PASSTHROUGH_VIDEO_CODECS.has(avi.videoCodec), false);
    assert.strictEqual(avi.needsRemux, true);
  });

  await test("extractSubtitleTrackByIndex extracts track 0, track 1, and returns null for invalid index", async () => {
    const vtt0 = await extractSubtitleTrackByIndex(fixtures.ep1Mkv, 0);
    const vtt1 = await extractSubtitleTrackByIndex(fixtures.ep1Mkv, 1);
    const vttBad = await extractSubtitleTrackByIndex(fixtures.ep1Mkv, 99);
    assert.ok(vtt0 && vtt0.includes("WEBVTT") && vtt0.includes("important decision"));
    assert.strictEqual((vtt0.match(/-->/g) || []).length, 3);
    assert.ok(vtt1 && vtt1.includes("wichtige Entscheidung"));
    assert.strictEqual((vtt1.match(/-->/g) || []).length, 2);
    assert.strictEqual(vttBad, null);
  });

  await test("extractAudioChunkPcm16k extracts 16kHz Float32 PCM per audio track and respects AbortSignal", async () => {
    const pcm0 = await extractAudioChunkPcm16k(fixtures.ep1Mkv, 0, 1.0, null, 0);
    const pcm1 = await extractAudioChunkPcm16k(fixtures.ep1Mkv, 0, 1.0, null, 1);
    assert.ok(pcm0 instanceof Float32Array);
    assert.ok(pcm0.length >= 15000 && pcm0.length <= 17000, `Expected ~16000 samples, got ${pcm0.length}`);
    assert.ok(pcm1.length >= 15000 && pcm1.length <= 17000);

    // Verify non-silent energy on both tracks
    let energy0 = 0;
    for (let i = 0; i < pcm0.length; i++) energy0 += pcm0[i] * pcm0[i];
    assert.ok(energy0 > 1.0, "Expected non-silent PCM signal on track 0");

    // Verify pre-aborted signal returns empty immediately
    const ac = new AbortController();
    ac.abort();
    const aborted = await extractAudioChunkPcm16k(fixtures.ep1Mkv, 0, 2.0, ac.signal, 0);
    assert.strictEqual(aborted.length, 0);
  });

  // --------------------------------------------------------------------------
  // SUITE 3: LocalMediaServer (HTTP 206, CORS, Remux, Cleanup & Security)
  // --------------------------------------------------------------------------
  suite("3. LocalMediaServer (206 Range, CORS, Remux, /net Proxy & Security)");

  const mediaServer = new LocalMediaServer();
  const mediaPort = await mediaServer.start();
  try {
    const mp4Info = await probeMediaInfo(fixtures.ep2Mp4);
    const mkvInfo = await probeMediaInfo(fixtures.ep1Mkv);
    const regMp4 = mediaServer.registerMedia(fixtures.ep2Mp4, mp4Info);
    const regMkv = mediaServer.registerMedia(fixtures.ep1Mkv, mkvInfo);

    await test("OPTIONS preflight returns 204 with full CORS headers", async () => {
      const res = await httpRequest(regMp4.directUrl, { method: "OPTIONS" });
      assert.strictEqual(res.status, 204);
      assert.strictEqual(res.headers["access-control-allow-origin"], "*");
      assert.ok((res.headers["access-control-allow-headers"] || "").includes("Range"));
    });

    await test("/media/<id> serves full 200, sliced 206 byte ranges, and 416 for out-of-bounds", async () => {
      const statSize = fs.statSync(fixtures.ep2Mp4).size;
      const full = await httpRequest(regMp4.directUrl);
      assert.strictEqual(full.status, 200);
      assert.strictEqual(full.body.length, statSize);
      assert.strictEqual(full.headers["access-control-allow-origin"], "*");

      const part = await httpRequest(regMp4.directUrl, { headers: { Range: "bytes=100-1123" } });
      assert.strictEqual(part.status, 206);
      assert.strictEqual(part.body.length, 1024);
      assert.strictEqual(part.headers["content-range"], `bytes 100-1123/${statSize}`);
      assert.deepStrictEqual(part.body, full.body.subarray(100, 1124));

      const oob = await httpRequest(regMp4.directUrl, { headers: { Range: `bytes=${statSize + 500}-` } });
      assert.strictEqual(oob.status, 416);

      const notFound = await httpRequest(`http://127.0.0.1:${mediaPort}/media/nonexistent123`);
      assert.strictEqual(notFound.status, 404);
    });

    await test("/remux/<id> streams fragmented MP4 with selectable audio track and cleans up child process on abort", async () => {
      const res0 = await httpRequest(`${regMkv.remuxBaseUrl}?start=0&audio=0`, { maxBytes: 24576 });
      assert.strictEqual(res0.status, 200);
      assert.strictEqual(res0.headers["access-control-allow-origin"], "*");
      assert.ok(res0.body.includes(Buffer.from("ftyp")), "Missing ftyp box on track 0 remux");

      const res1 = await httpRequest(`${regMkv.remuxBaseUrl}?start=1.5&audio=1`, { maxBytes: 24576 });
      assert.strictEqual(res1.status, 200);
      assert.ok(res1.body.includes(Buffer.from("ftyp")), "Missing ftyp box on track 1 seeked remux");

      // Give server a beat to tear down aborted ffmpeg child processes — zero leaks!
      await sleep(250);
      assert.strictEqual(mediaServer._activeProcs.size, 0, "FFmpeg remux child leaked after disconnect!");
    });

    await test("/net?url= proxies valid HTTP streams and rejects file:// / javascript: SSRF schemes", async () => {
      const proxied = await httpRequest(mediaServer.getNetworkProxyUrl(regMp4.directUrl), { maxBytes: 24576 });
      assert.strictEqual(proxied.status, 200);
      assert.strictEqual(proxied.headers["access-control-allow-origin"], "*");
      assert.ok(proxied.body.includes(Buffer.from("ftyp")));

      const badFile = await httpRequest(mediaServer.getNetworkProxyUrl("file:///etc/passwd"));
      assert.strictEqual(badFile.status, 400);

      const badJs = await httpRequest(mediaServer.getNetworkProxyUrl("javascript:alert(1)"));
      assert.strictEqual(badJs.status, 400);

      const emptyUrl = await httpRequest(`http://127.0.0.1:${mediaPort}/net`);
      assert.strictEqual(emptyUrl.status, 400);

      await sleep(200);
      assert.strictEqual(mediaServer._activeProcs.size, 0, "FFmpeg /net child leaked after disconnect!");
    });
  } finally {
    mediaServer.stop();
  }

  // --------------------------------------------------------------------------
  // SUITE 4: Subtitle Cache & SRT Serialization
  // --------------------------------------------------------------------------
  suite("4. Permanent Subtitle Cache & SRT Serialization");

  await test("formatSrtTimestamp handles 0, negatives, hours, and millisecond rounding", () => {
    assert.strictEqual(subtitleCache.formatSrtTimestamp(0), "00:00:00,000");
    assert.strictEqual(subtitleCache.formatSrtTimestamp(-12), "00:00:00,000");
    assert.strictEqual(subtitleCache.formatSrtTimestamp(3661.25), "01:01:01,250");
    assert.strictEqual(subtitleCache.formatSrtTimestamp(65.004), "00:01:05,004");
  });

  await test("cuesToSrt sorts cues, enforces minimum duration, and strips blank entries", () => {
    const srt = subtitleCache.cuesToSrt([
      { startTime: 5.0, endTime: 5.05, text: "  Second line  " },
      { startTime: 1.0, endTime: 2.5, text: "First line" },
      { startTime: 3.0, endTime: 4.0, text: "   " },
    ]);
    assert.ok(srt.startsWith("1\n00:00:01,000 --> 00:00:02,500\nFirst line"));
    assert.ok(srt.includes("2\n00:00:05,000 --> 00:00:05,350\nSecond line"));
    assert.strictEqual((srt.match(/-->/g) || []).length, 2);
  });

  await test("saveCachedSrt / loadCachedSrt round-trips cleanly and detects content changes", () => {
    const fp1 = subtitleCache.computeMediaFingerprint(fixtures.ep2Mp4);
    const fp2 = subtitleCache.computeMediaFingerprint(fixtures.ep2Mp4);
    assert.strictEqual(fp1, fp2);

    assert.strictEqual(subtitleCache.loadCachedSrt(fixtures.ep2Mp4), null);
    const savedPath = subtitleCache.saveCachedSrt(fixtures.ep2Mp4, [
      { startTime: 0.5, endTime: 2.0, text: "Cached line one." },
    ]);
    assert.ok(savedPath && fs.existsSync(savedPath));
    assert.ok(savedPath.startsWith(TMP_DATA), "Cache MUST write into isolated DEUTSCHSTREAM_DATA_DIR");

    const loaded = subtitleCache.loadCachedSrt(fixtures.ep2Mp4);
    assert.ok(loaded && loaded.source === "cached-asr" && loaded.content.includes("Cached line one."));
  });

  // --------------------------------------------------------------------------
  // SUITE 5: AutoSubtitleExtractor (Sibling + Embedded MKV Resolution)
  // --------------------------------------------------------------------------
  suite("5. AutoSubtitleExtractor (Sibling & Embedded Resolution)");

  await test("fileUriToPath decodes file:// URIs with spaces and leaves plain paths intact", () => {
    assert.strictEqual(fileUriToPath("file:///home/user/My%20Movie.mkv"), "/home/user/My Movie.mkv");
    assert.strictEqual(fileUriToPath("/plain/path/video.mp4"), "/plain/path/video.mp4");
    assert.strictEqual(fileUriToPath(""), "");
  });

  await test("AutoSubtitleExtractor resolves sibling .en.srt, embedded MKV subs, and null for silent video", async () => {
    const extractor = new AutoSubtitleExtractor();
    const sib = await extractor.resolveForMedia(fixtures.ep2Mp4);
    assert.ok(sib && sib.source === "sibling" && sib.content.includes("important decision"));

    const emb = await extractor.resolveForMedia(fixtures.ep1Mkv);
    assert.ok(emb && emb.source === "embedded-ffmpeg" && emb.content.includes("important decision"));

    const none = await extractor.resolveForMedia(fixtures.silentMp4);
    assert.strictEqual(none, null);
  });

  // --------------------------------------------------------------------------
  // SUITE 6: Playback History, Natural Episode Sorting & LocalStore Merge
  // --------------------------------------------------------------------------
  suite("6. Playback History, Natural Episode Sort & LocalStore CRDT");

  await test("playbackHistory enforces 3s start / 10s end thresholds and sorts getRecentFiles()", async () => {
    playbackHistory.saveResumePosition(fixtures.ep1Mkv, 1.5, 100, 0);
    assert.strictEqual(playbackHistory.getResumeEntry(fixtures.ep1Mkv), null, "<3s must not trigger resume");

    playbackHistory.saveResumePosition(fixtures.ep1Mkv, 35.25, 100, 1);
    const r1 = playbackHistory.getResumeEntry(fixtures.ep1Mkv);
    assert.ok(r1 && r1.position === 35.25 && r1.audioTrackIndex === 1);

    await sleep(10);
    playbackHistory.saveResumePosition(fixtures.ep2Mp4, 18.0, 100, 0);
    const recents = playbackHistory.getRecentFiles(5);
    assert.ok(recents.length >= 2);
    assert.strictEqual(recents[0].filePath, path.resolve(fixtures.ep2Mp4));

    playbackHistory.saveResumePosition(fixtures.ep1Mkv, 95.0, 100, 1);
    assert.strictEqual(playbackHistory.getResumeEntry(fixtures.ep1Mkv), null, "Last 10s must clear resume");
  });

  await test("scanSiblingVideos uses natural numeric ordering (Ep1 -> Ep2 -> Ep10)", () => {
    const siblings = playbackHistory.scanSiblingVideos(fixtures.ep1Mkv);
    const names = siblings.map((s) => s.fileName).filter((n) => n.startsWith("Show_Ep"));
    assert.deepStrictEqual(names, ["Show_Ep1_Pilot.mkv", "Show_Ep2_Next.mp4", "Show_Ep10_Finale.mp4"]);
  });

  await test("localStore persists settings atomically and resolves vocab CRDT merge conflicts", () => {
    const saved = localStore.saveSettings({ immersionPercent: 45, volume: 1.6, eqPreset: "dialogue" });
    assert.strictEqual(saved.immersionPercent, 45);
    assert.strictEqual(saved.volume, 1.6);
    assert.strictEqual(localStore.getSettings().eqPreset, "dialogue");

    const localV = {
      haus: {
        german: "das Haus",
        english: "house",
        status: "learning",
        timesSeen: 10,
        timesTested: 2,
        lastTestedAt: 1000,
        scenes: [
          { sentence: "Scene 1", timestamp: 10 },
          { sentence: "Scene 2", timestamp: 20 },
        ],
      },
    };
    const remoteV = {
      haus: {
        german: "das Haus",
        english: "house",
        status: "known",
        timesSeen: 4,
        timesTested: 3,
        lastTestedAt: 2000,
        scenes: [
          { sentence: "Scene 2", timestamp: 20.2 }, // duplicate within 1s -> deduped!
          { sentence: "Scene 3", timestamp: 30 },
          { sentence: "Scene 4", timestamp: 40 },
        ],
      },
      buch: { german: "das Buch", english: "book", status: "new", timesSeen: 1 },
    };
    const merged = localStore.mergeVocabMaps(localV, remoteV);
    assert.strictEqual(merged.haus.status, "known", "Fresher lastTestedAt must win status");
    assert.strictEqual(merged.haus.timesSeen, 10, "max(timesSeen) must be preserved");
    assert.strictEqual(merged.haus.scenes.length, 3, "Scenes must be deduped and capped at 3");
    assert.ok(merged.buch, "New remote lemmas must be preserved");
  });

  // --------------------------------------------------------------------------
  // SUITE 7: LocalSyncServer (HTTP + SSE Real-Time Chrome Sync)
  // --------------------------------------------------------------------------
  suite("7. LocalSyncServer (HTTP Sync & SSE Broadcast)");

  const syncPort = 48900 + Math.floor(Math.random() * 900);
  let callbackCount = 0;
  const syncServer = new LocalSyncServer({
    port: syncPort,
    onVocabSynced: () => {
      callbackCount += 1;
    },
  });
  const started = await syncServer.start();
  assert.strictEqual(started, true, "SyncServer failed to start");

  try {
    await test("GET /health returns ok, CORS allows chrome-extension://, and invalid routes return 404", async () => {
      const h = await httpRequest(`http://127.0.0.1:${syncPort}/health`, {
        headers: { Origin: "chrome-extension://abcdefghijklmnop" },
      });
      assert.strictEqual(h.status, 200);
      assert.strictEqual(h.headers["access-control-allow-origin"], "chrome-extension://abcdefghijklmnop");
      const json = JSON.parse(h.body.toString("utf8"));
      assert.strictEqual(json.ok, true);

      const nf = await httpRequest(`http://127.0.0.1:${syncPort}/unknown`);
      assert.strictEqual(nf.status, 404);
    });

    await test("POST /sync merges incoming Chrome vocab and rejects malformed JSON with 400", async () => {
      const okRes = await httpRequest(`http://127.0.0.1:${syncPort}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vocab: { entscheidung: { german: "die Entscheidung", english: "decision", status: "known", timesSeen: 5 } },
        }),
      });
      assert.strictEqual(okRes.status, 200);
      const data = JSON.parse(okRes.body.toString("utf8"));
      assert.strictEqual(data.ok, true);
      assert.ok(data.vocab.entscheidung);
      assert.strictEqual(callbackCount, 1);

      const badRes = await httpRequest(`http://127.0.0.1:${syncPort}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad json",
      });
      assert.strictEqual(badRes.status, 400);
    });

    await test("GET /events SSE delivers connected + sync_requested events on triggerDesktopSync()", async () => {
      const received = await new Promise((resolve, reject) => {
        let buf = "";
        const req = http.get(`http://127.0.0.1:${syncPort}/events`, (res) => {
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            buf += chunk;
            if (buf.includes("event: connected") && !buf.includes("event: sync_requested")) {
              syncServer.triggerDesktopSync();
            }
            if (buf.includes("event: sync_requested")) {
              req.destroy();
              resolve(buf);
            }
          });
        });
        req.on("error", (e) => {
          if (e.code === "ECONNRESET") return;
          reject(e);
        });
        setTimeout(() => reject(new Error("SSE timeout")), 3000);
      });
      assert.ok(received.includes("event: connected"));
      assert.ok(received.includes("event: sync_requested"));
    });
  } finally {
    syncServer.stop();
  }

  // --------------------------------------------------------------------------
  // SUITE 8: Shared German Immersion Engine Integration (Player VM Context)
  // --------------------------------------------------------------------------
  suite("8. Shared German Immersion Engine (Player Renderer Context)");

  await test("SrtVttAdapter + ReplacerEngine + VocabTracker + Pronunciation work end-to-end", async () => {
    const sandbox = { window: {}, console, Date, Math, Set, Map, Array, Object, String, Number, RegExp, JSON };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);

    const extScripts = [
      "adapters/srtVttAdapter.js",
      "engine/pronunciation.js",
      "engine/vocabTracker.js",
      "engine/replacer.js",
      "engine/quizTimer.js",
    ];
    for (const rel of extScripts) {
      vm.runInContext(fs.readFileSync(path.join(EXT_DIR, rel), "utf8"), ctx, { filename: rel });
    }

    const DS = sandbox.DeutschStream;
    const dict = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "data/de_freq_1000.json"), "utf8"));
    const lemmaMap = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "data/lemma_map.json"), "utf8"));

    const adapter = new DS.SrtVttAdapter();
    const cues = adapter.loadText(fs.readFileSync(fixtures.engSrt, "utf8"));
    assert.strictEqual(cues.length, 3);
    assert.ok(adapter.getActiveCue(1.0).text.includes("important decision"));

    const replacer = new DS.ReplacerEngine(dict, lemmaMap);
    const low = replacer.processCue(cues[0].text, { immersionPercent: 5, vocab: {}, cue: cues[0] });
    const high = replacer.processCue(cues[0].text, { immersionPercent: 95, vocab: {}, cue: cues[0] });
    assert.ok(high.swapped.length > low.swapped.length, "Higher immersion % must replace more words");

    // Known word pinning even at 1%
    const pinned = replacer.processCue("The house is quiet.", {
      immersionPercent: 1,
      vocab: { haus: { status: "known", german: "das Haus", english: "house" } },
    });
    assert.ok(pinned.swapped.some((s) => s.lemma === "haus"), "Known words must stay German at 1%");

    // Phonetic guide
    const phon = DS.Pronunciation.toEnglishPronunciation("die Entscheidung");
    assert.ok(phon && phon.length > 3, "Expected English pronunciation hint");

    // VocabTracker SM-2 promotion & demotion
    const memStore = { data: {}, async get() { return { vocab: this.data }; }, async set(o) { this.data = o.vocab; } };
    const tracker = new DS.VocabTracker(memStore);
    await tracker.recordQuizResult("haus", true, { sentence: "The Haus.", timestamp: 1.0 }, { german: "das Haus", english: "house" });
    assert.strictEqual(tracker.getVocab().haus.status, "learning");
    await tracker.recordQuizResult("haus", true);
    await tracker.recordQuizResult("haus", true);
    assert.strictEqual(tracker.getVocab().haus.status, "known");
    await tracker.recordQuizResult("haus", false, { sentence: "Missed Haus.", timestamp: 2.0 });
    assert.strictEqual(tracker.getVocab().haus.status, "learning");
    assert.strictEqual(tracker.getVocab().haus.correctStreak, 0);
  });

  // --------------------------------------------------------------------------
  // SUITE 9: Authentic German (de-DE) Pronunciation TTS & Disk Cache
  // --------------------------------------------------------------------------
  suite("9. Authentic German (de-DE) Pronunciation Audio & Disk Cache");

  await test("isValidMp3Buffer accepts genuine MP3/ID3 headers and rejects HTML/corrupt payloads", () => {
    const validSync = Buffer.concat([Buffer.from([0xff, 0xf3, 0x84, 0xc4]), Buffer.alloc(512)]);
    const validId3 = Buffer.concat([Buffer.from("ID3\x03\x00"), Buffer.alloc(512)]);
    const invalidHtml = Buffer.from("<html><body>Error 429</body></html>" + " ".repeat(400));
    const tooShort = Buffer.from([0xff, 0xf3, 0x84]);

    assert.strictEqual(germanTts.isValidMp3Buffer(validSync), true);
    assert.strictEqual(germanTts.isValidMp3Buffer(validId3), true);
    assert.strictEqual(germanTts.isValidMp3Buffer(invalidHtml), false);
    assert.strictEqual(germanTts.isValidMp3Buffer(tooShort), false);
  });

  await test("getGermanTtsAudio caches authentic de-DE MP3 permanently on disk and replays from cache", async () => {
    // Seed a valid cached entry and verify instant 0ms disk cache hit
    const seedWord = "die Entscheidung";
    const key = germanTts.getCacheKey(seedWord, "de-DE");
    assert.strictEqual(key, germanTts.getCacheKey("  die   ENTSCHEIDUNG ", "de-DE"));

    // Real network fetch test (falls back to synthetic cache check if offline)
    const first = await germanTts.getGermanTtsAudio("die Überraschung", { locale: "de-DE" });
    if (first.ok) {
      assert.strictEqual(first.mimeType, "audio/mpeg");
      assert.strictEqual(first.cached, false);
      assert.ok(Buffer.from(first.base64, "base64").length > 1000, "Expected real German MP3 bytes");

      const second = await germanTts.getGermanTtsAudio("die Überraschung", { locale: "de-DE" });
      assert.strictEqual(second.ok, true);
      assert.strictEqual(second.cached, true, "Second playback must hit 0ms local disk cache");
      assert.strictEqual(second.base64, first.base64);
    } else {
      // Offline fallback: verify disk cache round-trip directly
      fs.mkdirSync(germanTts.TTS_CACHE_DIR, { recursive: true });
      const fakeMp3 = Buffer.concat([Buffer.from([0xff, 0xf3, 0x84, 0xc4]), Buffer.alloc(400, 0xaa)]);
      fs.writeFileSync(path.join(germanTts.TTS_CACHE_DIR, `${key}.mp3`), fakeMp3);
      const hit = await germanTts.getGermanTtsAudio(seedWord, { locale: "de-DE" });
      assert.strictEqual(hit.ok, true);
      assert.strictEqual(hit.cached, true);
      assert.strictEqual(hit.mimeType, "audio/mpeg");
    }
  });

  // --------------------------------------------------------------------------
  // SUITE 10: Phase 1 — Multi-Language Registry, Normalization, TTS & Namespaced Vocab
  // --------------------------------------------------------------------------
  suite("10. Phase 1: Language Registry, Normalization, Multi-Locale TTS & Namespaced Vocab");

  await test("normalizeSourceToken & getSourceLookupCandidates handle Arabic harakat, prefixes & Urdu/Hindi", () => {
    assert.strictEqual(langRegistry.normalizeSourceToken("الْكِتَابُ", "ar"), "الكتاب");
    const arCands = langRegistry.getSourceLookupCandidates("وَالْكِتَابُ", "ar");
    assert.ok(arCands.includes("كتاب"), `Expected stripped root 'كتاب' in ${JSON.stringify(arCands)}`);
    assert.strictEqual(langRegistry.normalizeSourceToken("أَهمِّيَّة", "ar"), "اهميه");
    assert.strictEqual(langRegistry.normalizeSourceToken("كِتَاب", "ur"), "کتاب");
    assert.strictEqual(langRegistry.getPairMeta("ur->de").srcDir, "rtl");
    assert.strictEqual(langRegistry.getPairMeta("ar->de").srcDir, "rtl");
    assert.strictEqual(langRegistry.getPairMeta("hi->de").srcDir, "ltr");
    assert.strictEqual(langRegistry.getPairMeta("en->es").ttsLocale, "es-ES");
    assert.strictEqual(langRegistry.getPairMeta("en->it").ttsLocale, "it-IT");
  });

  await test("localStore namespaces vocab cleanly per language pair without colliding with en->de", () => {
    localStore.setVocab({ haus: { status: "known", german: "das Haus" } }, "en->de");
    localStore.setVocab({ casa: { status: "learning", german: "la casa" } }, "en->es");
    localStore.setVocab({ fiume: { status: "mastered", german: "il fiume" } }, "en->it");

    assert.ok(localStore.getVocab("en->de").haus && !localStore.getVocab("en->de").casa);
    assert.ok(localStore.getVocab("en->es").casa && !localStore.getVocab("en->es").haus);
    assert.ok(localStore.getVocab("en->it").fiume && !localStore.getVocab("en->it").casa);
  });

  await test("ttsEngine fetches & caches authentic Spanish (es-ES) and Italian (it-IT) pronunciation audio", async () => {
    const es = await ttsEngine.getTtsAudio("la decisión", { locale: "es-ES" });
    const it = await ttsEngine.getTtsAudio("la decisione", { locale: "it-IT" });
    if (es.ok && it.ok) {
      assert.strictEqual(es.mimeType, "audio/mpeg");
      assert.strictEqual(it.mimeType, "audio/mpeg");
      const esHit = await ttsEngine.getTtsAudio("la decisión", { locale: "es-ES" });
      assert.strictEqual(esHit.cached, true);
      assert.notStrictEqual(es.base64, it.base64);
    } else {
      assert.notStrictEqual(
        ttsEngine.getCacheKey("decision", "es-ES"),
        ttsEngine.getCacheKey("decision", "it-IT")
      );
    }
  });

  // --------------------------------------------------------------------------
  // SUITE 11: Phase 2 — Pack Compiler (Kaikki JSONL) & All 6 Multi-Language Packs
  // --------------------------------------------------------------------------
  suite("11. Phase 2: Kaikki Pack Compiler & Multi-Language Packs (ES, IT, UR, HI, AR)");

  await test("compileKaikkiPack compiles streaming Wiktionary JSONL into a validated multi-sense pack", async () => {
    const sampleJsonl = path.join(TMP_ROOT, "kaikki-sample.jsonl");
    const outPack = path.join(TMP_ROOT, "compiled-en-es.json");
    fs.writeFileSync(
      sampleJsonl,
      [
        JSON.stringify({
          word: "house",
          pos: "noun",
          translations: [{ code: "es", word: "casa", tags: ["feminine"], sense: "building for living" }],
        }),
        JSON.stringify({
          word: "bank",
          pos: "noun",
          translations: [
            { code: "es", word: "banco", tags: ["masculine"], sense: "financial money institution" },
            { code: "es", word: "orilla", tags: ["feminine"], sense: "edge of a river" },
          ],
        }),
      ].join("\n"),
      "utf8"
    );
    const compiled = await packBuilder.compileKaikkiPack({
      kaikkiPath: sampleJsonl,
      sourceLang: "en",
      targetLang: "es",
      outPath: outPack,
    });
    assert.strictEqual(compiled.entries.house.target, "casa");
    assert.strictEqual(compiled.entries.house.article, "la");
    assert.strictEqual(compiled.entries.bank.senses.length, 2);
  });

  await test("MultiReplacerEngine replaces cleanly across EN->ES, EN->IT, UR->DE, HI->DE & AR->DE", () => {
    // EN -> ES
    const esPack = loadLanguagePack("en->es", EXT_DIR);
    const esRep = new MultiReplacerEngine(esPack, { pairId: "en->es" });
    const esOut = esRep.processCue("Today we make an important decision about the house.", { immersionPercent: 60 });
    assert.ok(esOut.swapped.some((s) => s.lemma === "decisión" || s.lemma === "casa"), `Unexpected ES output: ${esOut.hybridText}`);

    // EN -> IT
    const itPack = loadLanguagePack("en->it", EXT_DIR);
    const itRep = new MultiReplacerEngine(itPack, { pairId: "en->it" });
    const itOut = itRep.processCue("The morning sun shines over the quiet river.", { immersionPercent: 60 });
    assert.ok(itOut.swapped.some((s) => s.lemma === "sole" || s.lemma === "fiume"), `Unexpected IT output: ${itOut.hybridText}`);

    // UR -> DE (RTL Urdu Nastaliq)
    const urPack = loadLanguagePack("ur->de", EXT_DIR);
    const urRep = new MultiReplacerEngine(urPack, { pairId: "ur->de" });
    const urOut = urRep.processCue("آج کا فیصلہ بہت اہم ہے", { immersionPercent: 80 });
    assert.ok(urOut.swapped.some((s) => s.lemma === "entscheidung"), `Expected Entscheidung in UR->DE: ${urOut.hybridText}`);

    // HI -> DE (Devanagari)
    const hiPack = loadLanguagePack("hi->de", EXT_DIR);
    const hiRep = new MultiReplacerEngine(hiPack, { pairId: "hi->de" });
    const hiOut = hiRep.processCue("आज का फैसला बहुत महत्वपूर्ण है", { immersionPercent: 80 });
    assert.ok(hiOut.swapped.some((s) => s.lemma === "entscheidung"), `Expected Entscheidung in HI->DE: ${hiOut.hybridText}`);

    // AR -> DE (Arabic with harakat & ال prefix!)
    const arPack = loadLanguagePack("ar->de", EXT_DIR);
    const arRep = new MultiReplacerEngine(arPack, { pairId: "ar->de" });
    const arOut = arRep.processCue("هٰذَا الْكِتَابُ مُهِمٌّ جِدًّا", { immersionPercent: 100 });
    assert.ok(arOut.swapped.some((s) => s.lemma === "buch"), `Expected Buch from الْكِتَابُ: ${arOut.hybridText}`);
    assert.ok(arOut.swapped.some((s) => s.lemma === "wichtig"), `Expected wichtig from مُهِمٌّ: ${arOut.hybridText}`);
  });

  // --------------------------------------------------------------------------
  // SUITE 12: Phase 3 — Context-Aware WSD & Sentence Context Aligner Cache
  // --------------------------------------------------------------------------
  suite("12. Phase 3: Context-Aware WSD & Look-Ahead Sentence Aligner");

  await test("Local sentence-context WSD disambiguates polysemous words in English, Urdu & Hindi", () => {
    const dePack = loadLanguagePack("en->de", EXT_DIR);
    const deRep = new MultiReplacerEngine(dePack, { pairId: "en->de" });

    const finance = deRep.processCue("I put my money into the bank account.", { immersionPercent: 100 });
    const river = deRep.processCue("We walked along the muddy bank beside the river water.", { immersionPercent: 100 });
    const finBank = finance.swapped.find((s) => s.sourceWord.toLowerCase() === "bank");
    const rivBank = river.swapped.find((s) => s.sourceWord.toLowerCase() === "bank");
    assert.strictEqual(finBank && finBank.lemma, "bank", "Money context must pick die Bank");
    assert.strictEqual(rivBank && rivBank.lemma, "ufer", "River context must pick das Ufer");

    const dirRight = deRep.processCue("Turn right at the next street corner.", { immersionPercent: 100 });
    const okRight = deRep.processCue("That is the right decision.", { immersionPercent: 100 });
    assert.strictEqual(dirRight.swapped.find((s) => s.sourceWord.toLowerCase() === "right").lemma, "rechts");
    assert.strictEqual(okRight.swapped.find((s) => s.sourceWord.toLowerCase() === "right").lemma, "richtig");

    const phraseRes = deRep.processCue("I would like some coffee right now.", { immersionPercent: 100 });
    assert.ok(phraseRes.swapped.some((s) => s.lemma === "möchten"), "Phrase 'would like' must map to möchten");

    // Urdu & Hindi کل / कल (yesterday vs tomorrow)
    const urRep = new MultiReplacerEngine(loadLanguagePack("ur->de", EXT_DIR), { pairId: "ur->de" });
    const urPast = urRep.processCue("کل بہت بارش ہوئی تھی", { immersionPercent: 100 });
    const urFuture = urRep.processCue("کل بارش ہوگی", { immersionPercent: 100 });
    assert.strictEqual(urPast.swapped.find((s) => s.sourceWord === "کل").lemma, "gestern");
    assert.strictEqual(urFuture.swapped.find((s) => s.sourceWord === "کل").lemma, "morgen");
  });

  await test("ContextAligner parses fenced JSON, calls Ollama endpoint, caches to disk & overrides static senses", async () => {
    const mockResp = "```json\n" + JSON.stringify({
      items: [
        {
          i: 0,
          words: [
            { src: "cold", target: "Erkältung", article: "die", lemma: "erkältung", pos: "noun", gloss: "illness" },
          ],
        },
      ],
    }) + "\n```";
    const parsed = contextAligner.parseAlignmentResponse(mockResp, "en");
    assert.strictEqual(parsed[0].cold.target, "Erkältung");

    // Spin up a lightweight local mock Ollama server
    const mockOllama = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: { content: mockResp } }));
      });
    });
    await new Promise((r) => mockOllama.listen(0, "127.0.0.1", r));
    const ollamaPort = mockOllama.address().port;

    try {
      const cue = { startTime: 1.0, endTime: 3.0, text: "She caught a terrible cold." };
      const first = await contextAligner.alignCueBatch({
        mediaId: "test-movie-wsd",
        pairId: "en->de",
        cues: [cue],
        settings: {
          contextAlignerMode: "ollama",
          ollamaUrl: `http://127.0.0.1:${ollamaPort}`,
          ollamaModel: "qwen2.5:3b",
        },
      });
      assert.strictEqual(first.ok, true);
      assert.strictEqual(first.newlyAligned, 1);
      assert.strictEqual(first.fromCache, false);

      const cueKey = contextAligner.getCueKey(cue);
      assert.strictEqual(first.byCueKey[cueKey].cold.target, "Erkältung");

      // Second call must hit permanent disk cache without calling Ollama again!
      const second = await contextAligner.alignCueBatch({
        mediaId: "test-movie-wsd",
        pairId: "en->de",
        cues: [cue],
        settings: {
          contextAlignerMode: "ollama",
          ollamaUrl: "http://127.0.0.1:1", // unreachable -> proves cache hit!
        },
      });
      assert.strictEqual(second.ok, true);
      assert.strictEqual(second.fromCache, true);
      assert.strictEqual(second.byCueKey[cueKey].cold.target, "Erkältung");

      // Verify MultiReplacerEngine applies alignedMap override with contextual gloss
      const rep = new MultiReplacerEngine(loadLanguagePack("en->de", EXT_DIR), { pairId: "en->de" });
      const res = rep.processCue(cue.text, { immersionPercent: 100, alignedMap: second.byCueKey[cueKey] });
      const coldTok = res.swapped.find((s) => s.sourceWord.toLowerCase() === "cold");
      assert.strictEqual(coldTok && coldTok.target, "Erkältung");
      assert.strictEqual(coldTok && coldTok.gloss, "illness");
    } finally {
      mockOllama.close();
    }
  });

  // --------------------------------------------------------------------------
  // SUITE 13: Phase 4 — Multilingual Whisper Turbo Routing & Lang-Tagged Cache
  // --------------------------------------------------------------------------
  suite("13. Phase 4: Multilingual ASR Routing (Parakeet vs Whisper Turbo) & Lang Cache");

  await test("selectAsrEngine routes EN to Parakeet and UR/HI/AR/ES/IT to Whisper Large-v3-Turbo", () => {
    const en = lookaheadWorker.selectAsrEngine("en");
    assert.strictEqual(en.engine, "parakeet");
    assert.strictEqual(en.language, "en");

    for (const lang of ["ur", "hi", "ar", "es", "it"]) {
      const w = lookaheadWorker.selectAsrEngine(lang);
      assert.strictEqual(w.engine, "whisper-turbo");
      assert.strictEqual(w.language, lang);
      assert.strictEqual(w.files.length, 3);
    }

    // Sentence splitting on Urdu (۔) and Hindi (।) terminators
    const urSplit = lookaheadWorker.splitSegmentIntoReadableCues(
      "آج کا فیصلہ بہت اہم ہے اور ہم سب گھر جا رہے ہیں ۔ کل بارش ہوگی اور ہم کتاب پڑھیں گے ۔",
      0,
      8,
      10
    );
    assert.ok(urSplit.length >= 2, `Expected Urdu segment split into >=2 cues, got ${urSplit.length}`);
  });

  await test("subtitleCache isolates per-source-language transcripts for the same video file", () => {
    const pEn = subtitleCache.saveCachedSrt(fixtures.ep1Mkv, [{ startTime: 0, endTime: 2, text: "English line" }], "en");
    const pUr = subtitleCache.saveCachedSrt(fixtures.ep1Mkv, [{ startTime: 0, endTime: 2, text: "اردو سطر" }], "ur");
    const pAr = subtitleCache.saveCachedSrt(fixtures.ep1Mkv, [{ startTime: 0, endTime: 2, text: "سطر عربي" }], "ar");
    assert.notStrictEqual(pEn, pUr);
    assert.notStrictEqual(pUr, pAr);
    assert.ok(subtitleCache.loadCachedSrt(fixtures.ep1Mkv, "en").content.includes("English line"));
    assert.ok(subtitleCache.loadCachedSrt(fixtures.ep1Mkv, "ur").content.includes("اردو سطر"));
    assert.ok(subtitleCache.loadCachedSrt(fixtures.ep1Mkv, "ar").content.includes("سطر عربي"));
  });

  // --------------------------------------------------------------------------
  // SUITE 14: Phase 5 — Urdu<->Hindi<->Roman Script Bridge & Deep Arabic Morphology
  // --------------------------------------------------------------------------
  suite("14. Phase 5: Urdu/Hindi Script Bridge & Deep Arabic Morphology");

  await test("scriptBridge converts cleanly between Hindi Devanagari, Urdu Nastaliq & Roman", () => {
    assert.strictEqual(scriptBridge.detectScript("آج کا فیصلہ"), "urdu");
    assert.strictEqual(scriptBridge.detectScript("आज का फैसला"), "hindi");
    assert.strictEqual(scriptBridge.detectScript("الكتاب مهم"), "arabic");
    assert.strictEqual(scriptBridge.detectScript("aaj ka faisla"), "latin");

    const hiToUr = scriptBridge.convertHindustaniScript("आज का फैसला बहुत अहम है।", "urdu");
    assert.ok(hiToUr.includes("آج") && hiToUr.includes("فیصلہ") && hiToUr.includes("۔"), `Unexpected HI->UR: ${hiToUr}`);

    const urToHi = scriptBridge.convertHindustaniScript("آج کا فیصلہ بہت اہم ہے؟", "hindi");
    assert.ok(urToHi.includes("आज") && urToHi.includes("फैसला") && urToHi.includes("?"), `Unexpected UR->HI: ${urToHi}`);

    const urToRom = scriptBridge.convertHindustaniScript("آج کا فیصلہ بہت اہم ہے", "roman");
    assert.ok(urToRom.includes("aaj") && urToRom.includes("faisla") && urToRom.includes("hai"), `Unexpected UR->Roman: ${urToRom}`);
  });

  await test("Cross-script Urdu<->Hindi lookup & deep Arabic proclitic+enclitic stemming resolve cleanly", () => {
    // Hindi Devanagari cue works directly on UR->DE pack!
    const urRep = new MultiReplacerEngine(loadLanguagePack("ur->de", EXT_DIR), { pairId: "ur->de" });
    const crossUr = urRep.processCue("आज का फैसला बहुत बड़ा घर है", { immersionPercent: 100 });
    assert.ok(crossUr.swapped.some((s) => s.lemma === "entscheidung"), `Expected cross-script Entscheidung: ${crossUr.hybridText}`);
    assert.ok(crossUr.swapped.some((s) => s.lemma === "haus"), `Expected cross-script Haus: ${crossUr.hybridText}`);

    // Deep Arabic morphology: possessive -ي (كتابي -> كتاب -> Buch), compound والـ + plural ات (والقرارات -> قرار -> Entscheidung)
    const arRep = new MultiReplacerEngine(loadLanguagePack("ar->de", EXT_DIR), { pairId: "ar->de" });
    const arMorph = arRep.processCue("كتابي الجديد والقرارات مهمة في المدينة", { immersionPercent: 100 });
    assert.ok(arMorph.swapped.some((s) => s.lemma === "buch"), `Expected Buch from كتابي: ${arMorph.hybridText}`);
    assert.ok(arMorph.swapped.some((s) => s.lemma === "entscheidung"), `Expected Entscheidung from والقرارات: ${arMorph.hybridText}`);
    assert.ok(arMorph.swapped.some((s) => s.lemma === "stadt"), `Expected Stadt from المدينة: ${arMorph.hybridText}`);
  });

  // --------------------------------------------------------------------------
  // SUITE 15: Universal Any-to-Any 42-Pair Concept Hub Matrix & LinguaStream
  // --------------------------------------------------------------------------
  suite("15. Universal Any-to-Any 42-Pair Matrix (EN/DE/ES/IT/UR/HI/AR)");

  await test("All 42 ordered language pairs compile, tokenize, replace & route ASR/TTS cleanly", () => {
    const allPairs = langRegistry.getAllSupportedPairs();
    assert.strictEqual(allPairs.length, 42, `Expected 7*6=42 pairs, got ${allPairs.length}`);

    const sampleByLang = {
      en: "Today we make an important decision about the house and the book.",
      de: "Heute treffen wir eine wichtige Entscheidung über das Haus und das Buch.",
      es: "Hoy tomamos una decisión importante sobre la casa y el libro.",
      it: "Oggi prendiamo una decisione importante sulla casa e sul libro.",
      ur: "آج کا فیصلہ گھر اور کتاب کے لیے بہت اہم ہے۔",
      hi: "आज का फैसला घर और किताब के लिए बहुत महत्वपूर्ण है।",
      ar: "اليوم نتخذ قرار مهم حول البيت والكتاب.",
    };

    for (const pairId of allPairs) {
      const meta = langRegistry.getPairMeta(pairId);
      const pack = loadLanguagePack(pairId, EXT_DIR);
      const entryCount = Object.keys(pack.entries || {}).length;
      assert.ok(entryCount >= 70, `Pair ${pairId} has too few entries (${entryCount})`);

      const rep = new MultiReplacerEngine(pack, { pairId });
      const res = rep.processCue(sampleByLang[meta.source], { immersionPercent: 75 });
      assert.ok(res.swapped.length >= 2, `Pair ${pairId} swapped too few words: "${res.hybridText}"`);

      // Verify BiDi direction metadata matches target script
      const expectedTgtDir = meta.target === "ur" || meta.target === "ar" ? "rtl" : "ltr";
      assert.strictEqual(meta.tgtDir, expectedTgtDir, `Wrong tgtDir on ${pairId}`);
      assert.strictEqual(res.swapped[0].tgtDir, expectedTgtDir, `Token missing tgtDir on ${pairId}`);

      // Verify ASR routing for source language
      const asr = lookaheadWorker.selectAsrEngine(meta.source);
      assert.strictEqual(asr.engine, meta.source === "en" ? "parakeet" : "whisper-turbo");
    }
  });

  await test("User-requested bidirectional pairs (HI->EN, UR->EN WSD, AR->EN, ES->EN, EN->AR BiDi) work accurately", () => {
    // HI -> EN (including कल yesterday vs tomorrow WSD!)
    const hiEn = new MultiReplacerEngine(loadLanguagePack("hi->en", EXT_DIR), { pairId: "hi->en" });
    const hiPast = hiEn.processCue("कल बहुत बारिश हुई थी", { immersionPercent: 100 });
    const hiFuture = hiEn.processCue("कल बारिश होगी", { immersionPercent: 100 });
    assert.strictEqual(hiPast.swapped.find((s) => s.sourceWord === "कल").lemma, "yesterday");
    assert.strictEqual(hiFuture.swapped.find((s) => s.sourceWord === "कल").lemma, "tomorrow");

    // UR -> EN (کل yesterday vs tomorrow WSD!)
    const urEn = new MultiReplacerEngine(loadLanguagePack("ur->en", EXT_DIR), { pairId: "ur->en" });
    const urPast = urEn.processCue("کل بارش ہوئی تھی", { immersionPercent: 100 });
    const urFuture = urEn.processCue("کل بارش ہوگی", { immersionPercent: 100 });
    assert.strictEqual(urPast.swapped.find((s) => s.sourceWord === "کل").lemma, "yesterday");
    assert.strictEqual(urFuture.swapped.find((s) => s.sourceWord === "کل").lemma, "tomorrow");

    // AR -> EN (with الـ prefix & possessive suffix)
    const arEn = new MultiReplacerEngine(loadLanguagePack("ar->en", EXT_DIR), { pairId: "ar->en" });
    const arOut = arEn.processCue("كتابي الجديد في المدينة", { immersionPercent: 100 });
    assert.ok(arOut.swapped.some((s) => s.lemma === "book"), `AR->EN missing book: ${arOut.hybridText}`);
    assert.ok(arOut.swapped.some((s) => s.lemma === "city"), `AR->EN missing city: ${arOut.hybridText}`);

    // ES -> EN
    const esEn = new MultiReplacerEngine(loadLanguagePack("es->en", EXT_DIR), { pairId: "es->en" });
    const esOut = esEn.processCue("La casa nueva tiene un libro importante.", { immersionPercent: 100 });
    assert.ok(esOut.swapped.some((s) => s.lemma === "house") && esOut.swapped.some((s) => s.lemma === "book"));

    // EN -> AR (LTR source -> RTL target token isolation!)
    const enAr = new MultiReplacerEngine(loadLanguagePack("en->ar", EXT_DIR), { pairId: "en->ar" });
    const enArOut = enAr.processCue("The house has a new book.", { immersionPercent: 100 });
    const bookTok = enArOut.swapped.find((s) => s.sourceWord.toLowerCase() === "book");
    assert.ok(bookTok && bookTok.target === "كتاب" && bookTok.tgtDir === "rtl");
  });

  // ============================================================================
  // Summary & Cleanup
  // ============================================================================
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log("\n=================================================================");
  console.log(` Results: ${passed} passed, ${failed} failed (${results.length} total)`);
  console.log("=================================================================");
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_) {}
  console.error("FATAL TEST ERROR:", err);
  process.exit(1);
});
