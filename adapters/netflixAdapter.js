(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  function decodeEntities(str) {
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

  function parseTtmlTime(value, tickRate) {
    if (!value || typeof value !== "string") return NaN;
    const v = value.trim();

    // Ticks format: e.g. "123456789t"
    const tickMatch = /^(\d+(?:\.\d+)?)t$/i.exec(v);
    if (tickMatch) {
      return Number(tickMatch[1]) / (tickRate || 10000000);
    }

    // Seconds / ms / min / hr suffix: "12.5s", "1250ms", "2m", "1h"
    const unitMatch = /^(\d+(?:\.\d+)?)(h|m|s|ms)$/i.exec(v);
    if (unitMatch) {
      const n = Number(unitMatch[1]);
      const unit = unitMatch[2].toLowerCase();
      if (unit === "h") return n * 3600;
      if (unit === "m") return n * 60;
      if (unit === "ms") return n / 1000;
      return n;
    }

    // Clock time: HH:MM:SS.mmm or HH:MM:SS:ff
    const clockMatch = /^(\d{1,2}):(\d{2}):(\d{2})(?:[.,](\d+)|:(\d{2}))?$/.exec(v);
    if (clockMatch) {
      const hh = Number(clockMatch[1]);
      const mm = Number(clockMatch[2]);
      const ss = Number(clockMatch[3]);
      let frac = 0;
      if (clockMatch[4]) {
        frac = Number("0." + clockMatch[4]);
      } else if (clockMatch[5]) {
        frac = Number(clockMatch[5]) / 30;
      }
      return hh * 3600 + mm * 60 + ss + frac;
    }

    return NaN;
  }

  function parseTTML(xmlText) {
    if (!xmlText || typeof xmlText !== "string") return [];

    const tickMatch = /ttp:tickRate="(\d+)"/i.exec(xmlText);
    const tickRate = tickMatch ? Number(tickMatch[1]) : 10000000;

    const cues = [];
    const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let match;

    while ((match = pRegex.exec(xmlText)) !== null) {
      const attrs = match[1] || "";
      const body = match[2] || "";

      const beginMatch = /\bbegin="([^"]+)"/i.exec(attrs);
      const endMatch = /\bend="([^"]+)"/i.exec(attrs);
      const durMatch = /\bdur="([^"]+)"/i.exec(attrs);
      if (!beginMatch) continue;

      const startTime = parseTtmlTime(beginMatch[1], tickRate);
      if (!Number.isFinite(startTime)) continue;

      let endTime = NaN;
      if (endMatch) {
        endTime = parseTtmlTime(endMatch[1], tickRate);
      } else if (durMatch) {
        const dur = parseTtmlTime(durMatch[1], tickRate);
        if (Number.isFinite(dur)) endTime = startTime + dur;
      }
      if (!Number.isFinite(endTime) || endTime <= startTime) {
        endTime = startTime + 3;
      }

      const text = decodeEntities(
        body
          .replace(/<br\s*\/?>/gi, " ")
          .replace(/<[^>]+>/g, " ")
      )
        .replace(/\s+/g, " ")
        .trim();

      if (!text) continue;
      cues.push({ startTime, endTime, text });
    }

    cues.sort((a, b) => a.startTime - b.startTime);
    return cues;
  }

  class NetflixAdapter {
    constructor(options) {
      this.options = options || {};
      this.onCuesLoaded = this.options.onCuesLoaded || function () {};
      this.onReset = this.options.onReset || function () {};
      this.cues = [];
    }

    handlePayload(xmlText) {
      const parsed = parseTTML(xmlText);
      if (parsed.length === 0) return false;
      this.cues = parsed;
      this.onCuesLoaded(this.cues);
      return true;
    }

    getActiveCue(currentTime) {
      if (!this.cues || this.cues.length === 0) return null;
      const t = Number(currentTime);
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
      this.cues = [];
    }
  }

  NetflixAdapter.parseTTML = parseTTML;
  NetflixAdapter.parseTtmlTime = parseTtmlTime;

  DS.NetflixAdapter = NetflixAdapter;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { NetflixAdapter, parseTTML, parseTtmlTime };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
