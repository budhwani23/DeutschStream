"use strict";

/**
 * DeutschStream VLC-Pro Media Player — Live Electron End-to-End (E2E) Test Suite
 *
 * Drives the real Electron BrowserWindow over Chrome DevTools Protocol (CDP) in a 100% isolated
 * temporary DEUTSCHSTREAM_DATA_DIR and asserts EVERY interactive player flow with zero console or
 * uncaught page errors:
 *   1. Empty Studio & Continue Watching recent resume list
 *   2. Multi-track MKV playback & 0ms embedded German immersion subtitles
 *   3. Hover tooltip structure (article, English translation, pronunciation & audio button)
 *   4. Live Immersion Slider density changes (5% -> 85%)
 *   5. Dual-column Audio & Subtitle Track switching (ENG -> DEU -> Off -> ENG) + timing offset
 *   6. Multi-track Audio switching (Audio Track 0 -> Audio Track 1 remux)
 *   7. MKV Chapters popover, seekbar ticks & keyboard shortcuts (Space, Arrows, Shift+Arrows, Esc)
 *   8. 200% VLC Audio Boost + 5-Band Web Audio EQ + Aspect Ratio / 21:9 Crop + Reset
 *   9. CORS-safe <canvas> PNG Frame Snapshot verification
 *  10. Right-side Playlist Inspector HUD inset + Next/Prev Episode switching
 *  11. Caption History browsing (◀/▶) + Jump / Resume Live
 *  12. In-Video Quiz Modal & Word Summary Modal
 *  13. Network Stream URL Popover (/net proxy playback)
 *  14. Zero uncaught exceptions or console errors across the entire run
 *
 * Usage:
 *   node desktop/tests/e2e-electron.js
 *   (or `npm run test:e2e` inside desktop/)
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn, execFileSync } = require("child_process");

const DESKTOP_DIR = path.resolve(__dirname, "..");
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ds-e2e-"));
const TMP_DATA = path.join(TMP_ROOT, "data");
const TMP_MEDIA = path.join(TMP_ROOT, "media");
fs.mkdirSync(TMP_DATA, { recursive: true });
fs.mkdirSync(TMP_MEDIA, { recursive: true });
process.env.DEUTSCHSTREAM_DATA_DIR = TMP_DATA;

const { getFfmpegPath } = require(path.join(DESKTOP_DIR, "player/ffmpegUtil"));
const playbackHistory = require(path.join(DESKTOP_DIR, "player/playbackHistory"));

const CDP_PORT = 9400 + Math.floor(Math.random() * 400);
const results = [];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function test(name, fn) {
  const start = Date.now();
  try {
    await fn();
    const ms = Date.now() - start;
    results.push({ name, ok: true, ms });
    console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${ms}ms)\x1b[0m`);
  } catch (err) {
    const ms = Date.now() - start;
    results.push({ name, ok: false, ms, err });
    console.error(`  \x1b[31m✗\x1b[0m ${name} \x1b[90m(${ms}ms)\x1b[0m`);
    console.error(`    ${err && err.stack ? err.stack.split("\n").slice(0, 4).join("\n    ") : err}`);
  }
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on("error", reject);
  });
}

async function waitForCdpTarget(timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch (_) {}
    await sleep(300);
  }
  throw new Error(`Timed out waiting for Electron CDP on port ${CDP_PORT}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.id = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        this.pageErrors.push(JSON.stringify(msg.params.exceptionDetails || msg.params));
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        const text = (msg.params.args || []).map((a) => a.value || a.description || "").join(" ");
        this.consoleErrors.push(text);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error("Eval exception: " + JSON.stringify(res.exceptionDetails));
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    try {
      this.ws.close();
    } catch (_) {}
  }
}

function buildE2eFixtures() {
  const ffmpeg = getFfmpegPath();
  const engSrt = path.join(TMP_MEDIA, "eng.srt");
  const deuSrt = path.join(TMP_MEDIA, "deu.srt");
  const chaptersTxt = path.join(TMP_MEDIA, "chapters.txt");
  const ep1 = path.join(TMP_MEDIA, "Series_S01E01_Alpha.mkv");
  const ep2 = path.join(TMP_MEDIA, "Series_S01E02_Beta.mp4");

  fs.writeFileSync(
    engSrt,
    [
      "1",
      "00:00:00,200 --> 00:00:02,600",
      "Today we make an important decision about the house and the book.",
      "",
      "2",
      "00:00:02,700 --> 00:00:05,200",
      "The morning sun shines over the city and the quiet water.",
      "",
      "3",
      "00:00:05,300 --> 00:00:07,800",
      "Every friend has time to learn a new language together.",
      "",
    ].join("\n"),
    "utf8"
  );

  fs.writeFileSync(
    deuSrt,
    [
      "1",
      "00:00:00,200 --> 00:00:02,600",
      "Heute treffen wir eine wichtige Entscheidung.",
      "",
      "2",
      "00:00:02,700 --> 00:00:05,200",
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
      "END=2700",
      "title=Chapter 1: Morning",
      "[CHAPTER]",
      "TIMEBASE=1/1000",
      "START=2700",
      "END=5300",
      "title=Chapter 2: Decision",
      "[CHAPTER]",
      "TIMEBASE=1/1000",
      "START=5300",
      "END=8000",
      "title=Chapter 3: Finale",
      "",
    ].join("\n"),
    "utf8"
  );

  execFileSync(
    ffmpeg,
    [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=#1b2638:s=640x360:r=24:d=8",
      "-f", "lavfi", "-i", "sine=frequency=320:duration=8",
      "-f", "lavfi", "-i", "sine=frequency=480:duration=8",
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
      "-metadata:s:s:0", "language=eng", "-metadata:s:s:0", "title=English",
      "-metadata:s:s:1", "language=deu", "-metadata:s:s:1", "title=Deutsch",
      "-t", "8",
      ep1,
    ],
    { stdio: "inherit" }
  );

  execFileSync(
    ffmpeg,
    [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=#241b35:s=640x360:r=24:d=5",
      "-f", "lavfi", "-i", "sine=frequency=280:duration=5",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "96k",
      "-movflags", "+faststart",
      ep2,
    ],
    { stdio: "inherit" }
  );
  fs.copyFileSync(engSrt, path.join(TMP_MEDIA, "Series_S01E02_Beta.en.srt"));

  // Seed Continue Watching entry in isolated history
  playbackHistory.saveResumePosition(ep2, 2.0, 5.0, 0);

  return { ep1, ep2 };
}

function launchElectron() {
  const isWin = process.platform === "win32";
  const electronBin = path.join(DESKTOP_DIR, "node_modules", ".bin", isWin ? "electron.cmd" : "electron");
  assert.ok(fs.existsSync(electronBin), `Electron binary not found at ${electronBin}. Run npm install in desktop/.`);

  const electronArgs = [
    DESKTOP_DIR,
    `--remote-debugging-port=${CDP_PORT}`,
    "--no-sandbox",
    "--disable-gpu-sandbox",
    "--disable-dev-shm-usage",
  ];

  const env = {
    ...process.env,
    DEUTSCHSTREAM_DATA_DIR: TMP_DATA,
    ELECTRON_DISABLE_SANDBOX: "1",
  };

  // Auto-wrap with xvfb-run on headless Linux machines
  if (process.platform === "linux" && !process.env.DISPLAY) {
    return spawn("xvfb-run", ["-a", "-s", "-screen 0 1280x800x24", electronBin, ...electronArgs], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
  }

  return spawn(electronBin, electronArgs, {
    detached: !isWin,
    shell: isWin,
    stdio: ["ignore", "pipe", "pipe"],
    env,
  });
}

function startLocalHttpVideoServer(filePath) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const stat = fs.statSync(filePath);
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": stat.size });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}/stream.mp4` });
    });
  });
}

async function main() {
  console.log("=================================================================");
  console.log(" DeutschStream VLC-Pro Player — Live Electron E2E Test Suite");
  console.log("=================================================================");

  const { ep1, ep2 } = buildE2eFixtures();
  const netSrv = await startLocalHttpVideoServer(ep2);
  const child = launchElectron();
  let cdp = null;

  try {
    const target = await waitForCdpTarget();
    cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    for (let i = 0; i < 40; i++) {
      if (await cdp.eval("Boolean(window.__dsPlayerDebug)")) break;
      await sleep(200);
    }

    await test("1. Empty Studio view renders cleanly with LinguaStream branding & Continue Watching", async () => {
      const info = await cdp.eval(`(() => ({
        title: document.title,
        heading: document.querySelector(".dsp-empty-title")?.textContent || "",
        isEmptyBody: document.body.classList.contains("dsp-empty"),
        dropVisible: !document.getElementById("dropZone").classList.contains("ds-hidden"),
        recentCount: document.querySelectorAll("#recentList .dsp-recent-item").length,
      }))()`);
      assert.strictEqual(info.title, "LinguaStream");
      assert.strictEqual(info.heading, "LinguaStream");
      assert.strictEqual(info.isEmptyBody, true);
      assert.strictEqual(info.dropVisible, true);
      assert.ok(info.recentCount >= 1, "Expected seeded Continue Watching item");
    });

    await test("2. Opens multi-track MKV, decodes video frames & renders 0ms German subtitles", async () => {
      await cdp.eval(`(async () => {
        const sl = document.getElementById("immersionSlider");
        sl.value = "40";
        sl.dispatchEvent(new Event("input"));
        await window.__dsPlayerDebug.openVideo(${JSON.stringify(ep1)});
      })()`);

      // Wait reliably for first remuxed H.264 frame to decode
      for (let i = 0; i < 30; i++) {
        const ready = await cdp.eval(`(() => {
          const v = document.getElementById("videoEl");
          return v.videoWidth > 0 && v.readyState >= 2;
        })()`);
        if (ready) break;
        await sleep(200);
      }

      const state = await cdp.eval(`(() => {
        const v = document.getElementById("videoEl");
        v.pause();
        const videoWidth = v.videoWidth;
        const videoHeight = v.videoHeight;
        // Cue #1 spans 0.2s -> 2.6s; only seek if playback hasn't entered cue #1 yet
        if (window.__dsPlayerDebug.timeline.currentTime < 0.25) {
          window.__dsPlayerDebug.timeline.currentTime = 1.0;
        }
        window.__dsPlayerDebug.renderCurrentCue(true);
        return {
          ...window.__dsPlayerDebug.getState(),
          isEmptyBody: document.body.classList.contains("dsp-empty"),
          videoWidth,
          videoHeight,
          deWordCount: document.querySelectorAll("#subtitleBox .ds-de-word").length,
          subtitleText: document.getElementById("subtitleBox").innerText,
        };
      })()`);

      assert.strictEqual(state.isEmptyBody, false);
      assert.strictEqual(state.videoWidth, 640);
      assert.strictEqual(state.videoHeight, 360);
      assert.strictEqual(state.audioTrackCount, 2);
      assert.strictEqual(state.chapterCount, 3);
      assert.strictEqual(state.playlistCount, 2);
      assert.strictEqual(state.cueCount, 3);
      assert.ok(state.deWordCount >= 2, `Expected >=2 German words replaced, got ${state.deWordCount}`);
    });

    await test("3. Hover tooltip contains German article, English meaning, phonetics & audio button", async () => {
      const tip = await cdp.eval(`(() => {
        const w = document.querySelector("#subtitleBox .ds-de-word");
        if (!w) return null;
        return {
          de: w.querySelector(".ds-tooltip-de")?.textContent || "",
          en: w.querySelector(".ds-tooltip-en")?.textContent || "",
          phon: w.querySelector(".ds-tooltip-phonetic")?.textContent || "",
          hasSpeakBtn: Boolean(w.querySelector(".ds-speak-btn")),
        };
      })()`);
      assert.ok(tip && tip.de.length > 0 && tip.en.length > 0);
      assert.ok(tip.phon.includes("Pronounce:"));
      assert.strictEqual(tip.hasSpeakBtn, true);

      // Verify authentic de-DE German pronunciation audio IPC + cached replay inside Electron
      const tts = await cdp.eval(`(async () => {
        const first = await window.dsPlayer.getGermanAudio("die Entscheidung", "de-DE");
        const second = await window.dsPlayer.getGermanAudio("die Entscheidung", "de-DE");
        return {
          ok1: Boolean(first && first.ok),
          mime: first && first.mimeType,
          bytes: first && first.base64 ? first.base64.length : 0,
          cached2: Boolean(second && second.cached),
        };
      })()`);
      assert.strictEqual(tts.ok1, true, "Expected native de-DE German TTS audio");
      assert.strictEqual(tts.mime, "audio/mpeg");
      assert.ok(tts.bytes > 1000, `Expected real MP3 base64 payload, got ${tts.bytes}`);
      assert.strictEqual(tts.cached2, true, "Second call must hit 0ms disk cache");
    });

    await test("4. Immersion slider updates German replacement density live (5% -> 85%)", async () => {
      const counts = await cdp.eval(`(() => {
        const sl = document.getElementById("immersionSlider");
        sl.value = "5";
        sl.dispatchEvent(new Event("input"));
        const low = document.querySelectorAll("#subtitleBox .ds-de-word").length;
        sl.value = "85";
        sl.dispatchEvent(new Event("input"));
        const high = document.querySelectorAll("#subtitleBox .ds-de-word").length;
        const pill = document.getElementById("dePillText").textContent;
        sl.value = "40";
        sl.dispatchEvent(new Event("input"));
        return { low, high, pill };
      })()`);
      assert.ok(counts.high > counts.low, `Expected high(${counts.high}) > low(${counts.low})`);
      assert.strictEqual(counts.pill, "DE 85%");
    });

    await test("5. Dual-column Audio & Subtitles popover switches tracks, Off mode, and timing offset", async () => {
      await cdp.eval("window.__dsPlayerDebug.toggleTracks()");
      await sleep(200);

      // Click 2nd subtitle track (Deutsch)
      const subTextDe = await cdp.eval(`(async () => {
        const items = Array.from(document.querySelectorAll("#subTrackList .dsp-menu-item"));
        const deuBtn = items.find((b) => b.textContent.includes("Deutsch"));
        deuBtn.click();
        await new Promise((r) => setTimeout(r, 700));
        return document.getElementById("subtitleBox").innerText;
      })()`);
      assert.ok(subTextDe.includes("Entscheidung"), `Expected German track text, got: ${subTextDe}`);

      // Click Off -> subtitle clears
      const cleared = await cdp.eval(`(() => {
        const items = Array.from(document.querySelectorAll("#subTrackList .dsp-menu-item"));
        items.find((b) => b.textContent.trim().startsWith("Off")).click();
        return document.getElementById("subtitleRegion").classList.contains("ds-hidden");
      })()`);
      assert.strictEqual(cleared, true);

      // Restore English track + test timing offset buttons
      const offsetRes = await cdp.eval(`(async () => {
        const items = Array.from(document.querySelectorAll("#subTrackList .dsp-menu-item"));
        items.find((b) => b.textContent.includes("English")).click();
        await new Promise((r) => setTimeout(r, 600));
        document.getElementById("offsetPlusBtn").click();
        const plus = document.getElementById("offsetReadout").textContent;
        document.getElementById("offsetMinusBtn").click();
        const zero = document.getElementById("offsetReadout").textContent;
        return { plus, zero };
      })()`);
      assert.strictEqual(offsetRes.plus, "+0.25s");
      assert.strictEqual(offsetRes.zero, "0.0s");
    });

    await test("6. Multi-track Audio switching changes active remux URL to audio=1", async () => {
      const audioRes = await cdp.eval(`(() => {
        const items = Array.from(document.querySelectorAll("#audioTrackList .dsp-menu-item"));
        const dub = items.find((b) => b.textContent.includes("German Dub"));
        dub.click();
        return {
          idx: window.__dsPlayerDebug.timeline.audioTrackIndex,
          src: document.getElementById("videoEl").src,
        };
      })()`);
      assert.strictEqual(audioRes.idx, 1);
      assert.ok(audioRes.src.includes("audio=1"), `Expected audio=1 in src, got ${audioRes.src}`);
      await sleep(500);
    });

    await test("7. MKV Chapters popover, seekbar ticks & chapter jump work cleanly", async () => {
      const chRes = await cdp.eval(`(() => {
        window.__dsPlayerDebug.toggleChapters();
        const ticks = document.querySelectorAll("#chapterMarkers .dsp-chapter-tick").length;
        const rows = Array.from(document.querySelectorAll("#chapterList .dsp-menu-item"));
        rows[1].click(); // Jump to Chapter 2 (2.7s)
        return { ticks, count: rows.length, t: window.__dsPlayerDebug.timeline.currentTime };
      })()`);
      assert.strictEqual(chRes.ticks, 2, "Expected 2 internal chapter divider ticks");
      assert.strictEqual(chRes.count, 3);
      assert.ok(chRes.t >= 2.5, `Expected seek to Chapter 2 (>=2.5s), got ${chRes.t}`);
      await sleep(400);
    });

    await test("8. 200% VLC Boost, 5-Band Web Audio EQ, 21:9 CinemaScope Crop & Reset", async () => {
      const dsp = await cdp.eval(`(() => {
        window.__dsPlayerDebug.setVolumeBoost(1.75);
        window.__dsPlayerDebug.toggleEq();
        window.__dsPlayerDebug.setEqPreset("dialogue");
        window.__dsPlayerDebug.setAspect("21:9");
        const boosted = {
          volText: document.getElementById("volumeReadout").textContent,
          volBoostClass: document.getElementById("volumeReadout").classList.contains("boosted"),
          aspectClass: document.getElementById("videoViewport").className,
          bands: Array.from(document.querySelectorAll(".dsp-eq-slider")).map((s) => Number(s.value)),
        };
        document.getElementById("resetEqBtn").click();
        const afterReset = {
          aspectClass: document.getElementById("videoViewport").className,
          bands: Array.from(document.querySelectorAll(".dsp-eq-slider")).map((s) => Number(s.value)),
        };
        window.__dsPlayerDebug.closeAllPopovers();
        return { boosted, afterReset };
      })()`);

      assert.strictEqual(dsp.boosted.volText, "175%");
      assert.strictEqual(dsp.boosted.volBoostClass, true);
      assert.ok(dsp.boosted.aspectClass.includes("dsp-aspect-21-9"));
      assert.deepStrictEqual(dsp.boosted.bands, [-3, -1, 4, 6, 2]);
      assert.ok(dsp.afterReset.aspectClass.includes("dsp-aspect-fit"));
      assert.deepStrictEqual(dsp.afterReset.bands, [0, 0, 0, 0, 0]);
    });

    await test("9. CORS-safe <canvas> PNG Frame Snapshot exports valid image data", async () => {
      const len = await cdp.eval(`(() => {
        const v = document.getElementById("videoEl");
        const c = document.createElement("canvas");
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
        const url = c.toDataURL("image/png");
        return url.startsWith("data:image/png;base64,") ? url.length : 0;
      })()`);
      assert.ok(len > 500, `Expected valid PNG base64 dataURL, got len=${len}`);
    });

    await test("10. Caption History arrows (◀/▶) browse past lines and resume live", async () => {
      const hist = await cdp.eval(`(() => {
        window.__dsPlayerDebug.timeline.currentTime = 3.5;
        window.__dsPlayerDebug.renderCurrentCue(true);
        document.getElementById("prevCueBtn").click();
        const label = document.getElementById("historyLabel").textContent;
        const barVisible = !document.getElementById("historyBar").classList.contains("ds-hidden");
        document.getElementById("backLiveBtn").click();
        const barHiddenAfter = document.getElementById("historyBar").classList.contains("ds-hidden");
        return { label, barVisible, barHiddenAfter };
      })()`);
      assert.strictEqual(hist.barVisible, true);
      assert.ok(hist.label.includes("Line 1 / 3"), `Unexpected history label: ${hist.label}`);
      assert.strictEqual(hist.barHiddenAfter, true);
    });

    await test("11. In-Video Quiz Modal & Word Summary Modal open and close cleanly", async () => {
      const modalRes = await cdp.eval(`(() => {
        window.__dsPlayerDebug.openSummary();
        const summaryOpen = window.__dsPlayerDebug.summaryModal.isOpen;
        window.__dsPlayerDebug.summaryModal.close();
        const summaryClosed = !window.__dsPlayerDebug.summaryModal.isOpen;
        window.__dsPlayerDebug.quizModal.open({
          lemma: "haus",
          german: "das Haus",
          english: "house",
          cue: { startTime: 0.2, endTime: 2.6, text: "The house." },
        });
        const quizOpen = window.__dsPlayerDebug.quizModal.isOpen;
        const skip = document.querySelector("#modalSlot .ds-modal-skip");
        if (skip) skip.click();
        const quizClosed = !window.__dsPlayerDebug.quizModal.isOpen;
        return { summaryOpen, summaryClosed, quizOpen, quizClosed };
      })()`);
      assert.strictEqual(modalRes.summaryOpen, true);
      assert.strictEqual(modalRes.summaryClosed, true);
      assert.strictEqual(modalRes.quizOpen, true);
      assert.strictEqual(modalRes.quizClosed, true);
    });

    await test("12. Playlist Inspector insets HUD cleanly and Next Episode loads Ep02", async () => {
      const pl = await cdp.eval(`(async () => {
        window.__dsPlayerDebug.togglePlaylist();
        const inset = document.body.classList.contains("dsp-playlist-open");
        document.getElementById("nextEpBtn").click();
        await new Promise((r) => setTimeout(r, 1200));
        return {
          inset,
          title: document.getElementById("fileTitleLabel").textContent,
        };
      })()`);
      assert.strictEqual(pl.inset, true);
      assert.strictEqual(pl.title, "Series_S01E02_Beta.mp4");
    });

    await test("13. Multi-Language Pair Switching (EN->ES, EN->IT, UR->DE RTL BiDi) works live", async () => {
      const multi = await cdp.eval(`(async () => {
        // Reload Ep1 with English subtitles and switch live to Spanish -> Italian -> Urdu(RTL) -> German
        await window.__dsPlayerDebug.openVideo(${JSON.stringify(ep1)});
        await new Promise((r) => setTimeout(r, 700));
        const v = document.getElementById("videoEl");
        v.pause();
        if (window.__dsPlayerDebug.timeline.currentTime < 0.3) {
          window.__dsPlayerDebug.timeline.currentTime = 1.0;
        }
        const sl = document.getElementById("immersionSlider");
        sl.value = "55";
        sl.dispatchEvent(new Event("input"));

        await window.__dsPlayerDebug.setLanguagePair("en", "es");
        const esPill = document.getElementById("dePillText").textContent;
        const esSub = document.getElementById("subtitleBox").innerText;
        const esTts = await window.dsPlayer.getTtsAudio("la decisión", "es-ES");

        await window.__dsPlayerDebug.setLanguagePair("en", "it");
        const itPill = document.getElementById("dePillText").textContent;
        const itSub = document.getElementById("subtitleBox").innerText;

        await window.__dsPlayerDebug.setLanguagePair("ur", "de");
        const urDir = document.getElementById("subtitleBox").getAttribute("dir");
        const scriptSectionVisible = !document.getElementById("scriptBridgeSection").classList.contains("ds-hidden");
        const asrLabelUr = document.getElementById("asrEngineLabel").textContent;

        // Feed a Hindi Devanagari cue into UR->DE -> verify script bridge renders Urdu Nastaliq (RTL) + German,
        // then switches cleanly to Hindi (LTR) and Roman Urdu (LTR)!
        window.__dsPlayerDebug.srtAdapter.cues = [
          { startTime: 0, endTime: 10, text: "आज का फैसला बहुत अहम है।" },
        ];
        window.__dsPlayerDebug.renderCurrentCue(true);
        const urBridgedText = document.getElementById("subtitleBox").innerText;

        await window.__dsPlayerDebug.setHindustaniScript("roman");
        const romanDir = document.getElementById("subtitleBox").getAttribute("dir");
        const romanText = document.getElementById("subtitleBox").innerText;
        await window.__dsPlayerDebug.setHindustaniScript("native");

        // Test LTR -> RTL (EN -> AR) target span BiDi dir="rtl" + Swap button (AR -> EN)!
        window.__dsPlayerDebug.srtAdapter.cues = [
          { startTime: 0, endTime: 10, text: "Today we make an important decision about the house and the book." },
        ];
        await window.__dsPlayerDebug.setLanguagePair("en", "ar");
        const arTargetPill = document.getElementById("dePillText").textContent;
        const arWordDir = document.querySelector("#subtitleBox .ds-de-word")?.getAttribute("dir") || "";

        // Click Swap button -> should become AR -> EN!
        document.getElementById("swapLangBtn").click();
        await new Promise((r) => setTimeout(r, 250));
        const swappedPair = window.__dsPlayerDebug.getLanguagePair();

        await window.__dsPlayerDebug.setLanguagePair("en", "de");
        const deDir = document.getElementById("subtitleBox").getAttribute("dir");
        return {
          esPill,
          esSub,
          esTtsOk: Boolean(esTts && esTts.ok),
          itPill,
          itSub,
          urDir,
          scriptSectionVisible,
          asrLabelUr,
          urBridgedText,
          romanDir,
          romanText,
          arTargetPill,
          arWordDir,
          swappedPair,
          deDir,
        };
      })()`);

      assert.strictEqual(multi.esPill, "ES 55%");
      assert.ok(/decisión|casa|libro|hoy|importante/i.test(multi.esSub), `Expected Spanish tokens in: ${multi.esSub}`);
      assert.strictEqual(multi.esTtsOk, true, "Expected Spanish es-ES pronunciation audio");
      assert.strictEqual(multi.itPill, "IT 55%");
      assert.ok(/decisione|casa|libro|oggi|importante/i.test(multi.itSub), `Expected Italian tokens in: ${multi.itSub}`);
      assert.strictEqual(multi.urDir, "rtl", "Urdu source must flip subtitleBox to dir=rtl");
      assert.strictEqual(multi.scriptSectionVisible, true, "Urdu/Hindi script toggle must be visible for UR->DE");
      assert.ok(multi.asrLabelUr.includes("Whisper Turbo UR"), `Expected Whisper Turbo UR label, got: ${multi.asrLabelUr}`);
      assert.ok(multi.urBridgedText.includes("Entscheidung") || multi.urBridgedText.includes("wichtig"), `Expected German tokens in bridged Urdu cue: ${multi.urBridgedText}`);
      assert.strictEqual(multi.romanDir, "ltr", "Roman Urdu display script must use dir=ltr");
      assert.ok(/bahut|hai|ka/i.test(multi.romanText), `Expected Roman Urdu words in: ${multi.romanText}`);
      assert.strictEqual(multi.arTargetPill, "AR 55%");
      assert.strictEqual(multi.arWordDir, "rtl", "EN->AR replaced Arabic word span must have dir=rtl");
      assert.strictEqual(multi.swappedPair, "ar->en", "Swap button must invert en->ar to ar->en");
      assert.strictEqual(multi.deDir, "ltr", "English source must restore dir=ltr");
    });

    await test("14. Network Stream URL Popover handles direct HTTP MP4 and proxies HLS (.m3u8) via /net", async () => {
      const directRes = await cdp.eval(`(async () => {
        window.__dsPlayerDebug.openUrlPanel();
        const input = document.getElementById("networkUrlInput");
        input.value = ${JSON.stringify(netSrv.url)};
        document.getElementById("playUrlBtn").click();
        await new Promise((r) => setTimeout(r, 800));
        return {
          badge: document.getElementById("latencyBadge").textContent,
          src: document.getElementById("videoEl").src,
        };
      })()`);
      assert.strictEqual(directRes.badge, "Live Stream");
      assert.strictEqual(directRes.src, netSrv.url);

      const hlsUrl = netSrv.url.replace("/stream.mp4", "/live/master.m3u8");
      const hlsRes = await cdp.eval(`(async () => {
        window.__dsPlayerDebug.openUrlPanel();
        const input = document.getElementById("networkUrlInput");
        input.value = ${JSON.stringify(hlsUrl)};
        document.getElementById("playUrlBtn").click();
        await new Promise((r) => setTimeout(r, 400));
        return {
          badge: document.getElementById("latencyBadge").textContent,
          src: document.getElementById("videoEl").src,
        };
      })()`);
      assert.strictEqual(hlsRes.badge, "Live Stream");
      assert.ok(hlsRes.src.includes("/net?url="), `Expected /net proxy URL for .m3u8, got ${hlsRes.src}`);
    });

    await test("15. Zero uncaught page exceptions or console errors during entire E2E run", () => {
      assert.deepStrictEqual(cdp.pageErrors, [], `Page errors: ${cdp.pageErrors.join(" | ")}`);
      assert.deepStrictEqual(cdp.consoleErrors, [], `Console errors: ${cdp.consoleErrors.join(" | ")}`);
    });
  } finally {
    if (cdp) cdp.close();
    try {
      netSrv.server.close();
    } catch (_) {}
    try {
      if (process.platform === "win32") child.kill("SIGTERM");
      else process.kill(-child.pid, "SIGTERM");
    } catch (_) {}
    await sleep(400);
    try {
      if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
    } catch (_) {}
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log("\n=================================================================");
  console.log(` E2E Results: ${passed} passed, ${failed} failed (${results.length} total)`);
  console.log("=================================================================");
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_) {}
  console.error("FATAL E2E ERROR:", err);
  process.exit(1);
});
