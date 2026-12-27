(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  function decodeHtmlEntities(str) {
    if (!str || typeof str !== "string") return "";
    return str
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;|&#39;/g, "'")
      .replace(/&nbsp;/g, " ");
  }

  function cleanCueText(raw) {
    return decodeHtmlEntities(raw || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\r?\n+/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^[.,;:!?]+\s+/, "")
      .replace(/\s+([.,;:!?])/g, "$1")
      .trim();
  }

  function parseJson3(raw) {
    let data;
    try {
      data = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch (_) {
      return [];
    }
    if (!data || !Array.isArray(data.events)) return [];

    const cues = [];
    for (let i = 0; i < data.events.length; i++) {
      const ev = data.events[i];
      if (!ev || !Array.isArray(ev.segs)) continue;
      const startMs = Number(ev.tStartMs);
      if (!Number.isFinite(startMs)) continue;
      const durMs = Number(ev.dDurationMs);
      const rawText = ev.segs.map((s) => (s && s.utf8 ? s.utf8 : "")).join("");
      const text = cleanCueText(rawText);
      if (!text) continue;

      const startTime = startMs / 1000;
      const endTime =
        Number.isFinite(durMs) && durMs > 0 ? (startMs + durMs) / 1000 : startTime + 3;
      cues.push({ startTime, endTime, text });
    }

    return normalizeCues(cues);
  }

  function parseXml(raw) {
    if (!raw || typeof raw !== "string") return [];
    const cues = [];

    // Format A: srv3 <p t="1234" d="2500">...</p>
    const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let match;
    while ((match = pRegex.exec(raw)) !== null) {
      const attrs = match[1] || "";
      const body = match[2] || "";
      const tMatch = /\bt="(\d+(?:\.\d+)?)"/i.exec(attrs);
      const dMatch = /\bd="(\d+(?:\.\d+)?)"/i.exec(attrs);
      if (!tMatch) continue;
      const startMs = Number(tMatch[1]);
      const durMs = dMatch ? Number(dMatch[1]) : 3000;
      const text = cleanCueText(body);
      if (!text) continue;
      cues.push({
        startTime: startMs / 1000,
        endTime: (startMs + Math.max(200, durMs)) / 1000,
        text,
      });
    }

    // Format B: classic <text start="1.23" dur="2.5">...</text>
    if (cues.length === 0) {
      const textRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
      while ((match = textRegex.exec(raw)) !== null) {
        const attrs = match[1] || "";
        const body = match[2] || "";
        const startMatch = /\bstart="(\d+(?:\.\d+)?)"/i.exec(attrs);
        const durMatch = /\bdur="(\d+(?:\.\d+)?)"/i.exec(attrs);
        if (!startMatch) continue;
        const startTime = Number(startMatch[1]);
        const dur = durMatch ? Number(durMatch[1]) : 3;
        const text = cleanCueText(body);
        if (!text) continue;
        cues.push({
          startTime,
          endTime: startTime + Math.max(0.2, dur),
          text,
        });
      }
    }

    return normalizeCues(cues);
  }

  function normalizeCues(cues) {
    if (!Array.isArray(cues) || cues.length === 0) return [];
    const sorted = cues
      .filter((c) => c && c.text && Number.isFinite(c.startTime))
      .sort((a, b) => a.startTime - b.startTime);

    // Merge consecutive cues with nearly identical startTime (multi-line captions)
    const merged = [];
    for (let i = 0; i < sorted.length; i++) {
      const cur = { ...sorted[i] };
      const prev = merged[merged.length - 1];
      if (prev && Math.abs(cur.startTime - prev.startTime) < 0.05) {
        if (!prev.text.includes(cur.text)) {
          prev.text = `${prev.text} ${cur.text}`.replace(/\s+/g, " ").trim();
        }
        prev.endTime = Math.max(prev.endTime, cur.endTime);
      } else {
        merged.push(cur);
      }
    }

    // Clamp overlapping auto-generated captions so they don't linger too long
    for (let i = 0; i < merged.length - 1; i++) {
      const cur = merged[i];
      const next = merged[i + 1];
      if (cur.endTime > next.startTime && next.startTime > cur.startTime) {
        cur.endTime = next.startTime;
      }
    }
    return merged;
  }

  function parsePayload(raw, url) {
    if (!raw || typeof raw !== "string") return [];
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("{")) {
      return parseJson3(trimmed);
    }
    if (trimmed.startsWith("<")) {
      return parseXml(trimmed);
    }
    return [];
  }

  function isLikelyEnglishUrl(url) {
    if (!url || typeof url !== "string") return true;
    try {
      const parsed = new URL(url, "https://www.youtube.com");
      // tlang (auto-translated target language) overrides lang (source language)
      const tlang = (parsed.searchParams.get("tlang") || "").toLowerCase();
      const lang = (parsed.searchParams.get("lang") || "").toLowerCase();
      const effectiveLang = tlang || lang;
      if (!effectiveLang) return true;
      return (
        effectiveLang === "en" ||
        effectiveLang.startsWith("en-") ||
        effectiveLang.startsWith("en_") ||
        effectiveLang === "a.en"
      );
    } catch (_) {
      return true;
    }
  }

  class YouTubeAdapter {
    constructor(options) {
      this.options = options || {};
      this.onCuesLoaded = this.options.onCuesLoaded || function () {};
      this.onReset = this.options.onReset || function () {};
      this.cues = [];
      this.lastVideoId = this._getCurrentVideoId();
      this._onNavigate = this._handleNavigate.bind(this);

      if (typeof global.addEventListener === "function") {
        global.addEventListener("yt-navigate-finish", this._onNavigate);
      }
    }

    _getCurrentVideoId() {
      try {
        const params = new URLSearchParams(global.location ? global.location.search : "");
        return params.get("v") || (global.location ? global.location.pathname : "");
      } catch (_) {
        return "";
      }
    }

    _handleNavigate() {
      const currentId = this._getCurrentVideoId();
      if (currentId !== this.lastVideoId) {
        this.lastVideoId = currentId;
        this.reset();
      }
    }

    handlePayload(payload, url) {
      // Only load English source tracks so EN -> DE replacement density matches the slider
      if (!isLikelyEnglishUrl(url)) {
        return false;
      }

      const parsed = parsePayload(payload, url);
      if (parsed.length === 0) return false;

      this.cues = parsed;
      this.onCuesLoaded(this.cues);
      return true;
    }

    getActiveCue(currentTime) {
      if (!this.cues || this.cues.length === 0) return null;
      const t = Number(currentTime);
      // Binary search for efficiency on long videos
      let lo = 0;
      let hi = this.cues.length - 1;
      let candidate = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (this.cues[mid].startTime <= t) {
          candidate = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (candidate >= 0) {
        const cue = this.cues[candidate];
        if (t >= cue.startTime && t <= cue.endTime) {
          return cue;
        }
      }
      return null;
    }

    getAllCues() {
      return this.cues;
    }

    reset() {
      this.cues = [];
      this.onReset();
    }

    destroy() {
      if (typeof global.removeEventListener === "function") {
        global.removeEventListener("yt-navigate-finish", this._onNavigate);
      }
      this.cues = [];
    }
  }

  YouTubeAdapter.parsePayload = parsePayload;
  YouTubeAdapter.parseJson3 = parseJson3;
  YouTubeAdapter.parseXml = parseXml;

  DS.YouTubeAdapter = YouTubeAdapter;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { YouTubeAdapter, parsePayload, parseJson3, parseXml };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
