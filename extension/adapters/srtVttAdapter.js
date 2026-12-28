(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  function parseTimestamp(raw) {
    if (!raw || typeof raw !== "string") return NaN;
    const clean = raw.trim().replace(",", ".");
    const parts = clean.split(":");
    if (parts.length === 3) {
      const hh = Number(parts[0]);
      const mm = Number(parts[1]);
      const ss = Number(parts[2]);
      if ([hh, mm, ss].every(Number.isFinite)) {
        return hh * 3600 + mm * 60 + ss;
      }
    } else if (parts.length === 2) {
      const mm = Number(parts[0]);
      const ss = Number(parts[1]);
      if ([mm, ss].every(Number.isFinite)) {
        return mm * 60 + ss;
      }
    }
    return NaN;
  }

  function cleanSubtitleText(raw) {
    return String(raw || "")
      .replace(/\{\\[^}]*\}/g, "") // Strip ASS/SSA override tags like {\an8}
      .replace(/<[^>]+>/g, " ")     // Strip HTML/VTT tags like <i>, <c>
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/\r?\n+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function parseSrtOrVtt(content) {
    if (!content || typeof content !== "string") return [];
    // Normalize BOM and line endings
    const normalized = content
      .replace(/^\uFEFF/, "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n");

    const blocks = normalized.split(/\n{2,}/);
    const cues = [];

    for (const block of blocks) {
      const lines = block
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      if (lines.length === 0) continue;

      // Skip WebVTT header / NOTE / STYLE blocks
      const firstUpper = lines[0].toUpperCase();
      if (
        firstUpper.startsWith("WEBVTT") ||
        firstUpper.startsWith("NOTE") ||
        firstUpper.startsWith("STYLE") ||
        firstUpper.startsWith("REGION")
      ) {
        continue;
      }

      const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
      if (timeLineIdx < 0) continue;

      const timeLine = lines[timeLineIdx];
      const arrowParts = timeLine.split("-->");
      if (arrowParts.length < 2) continue;

      const startRaw = arrowParts[0].trim().split(/\s+/)[0];
      const endRaw = arrowParts[1].trim().split(/\s+/)[0];

      const startTime = parseTimestamp(startRaw);
      const endTime = parseTimestamp(endRaw);
      if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) {
        continue;
      }

      const textLines = lines.slice(timeLineIdx + 1);
      const text = cleanSubtitleText(textLines.join(" "));
      if (!text) continue;

      cues.push({ startTime, endTime, text });
    }

    cues.sort((a, b) => a.startTime - b.startTime);
    return cues;
  }

  class SrtVttAdapter {
    constructor(content) {
      this.cues = content ? parseSrtOrVtt(content) : [];
    }

    loadText(content) {
      this.cues = parseSrtOrVtt(content);
      return this.cues;
    }

    getActiveCue(currentTime) {
      if (!this.cues || this.cues.length === 0) return null;
      const t = Number(currentTime);
      if (!Number.isFinite(t)) return null;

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

    getDuration() {
      if (!this.cues || this.cues.length === 0) return 0;
      return this.cues[this.cues.length - 1].endTime || 0;
    }

    reset() {
      this.cues = [];
    }
  }

  SrtVttAdapter.parseSrtOrVtt = parseSrtOrVtt;
  SrtVttAdapter.parseTimestamp = parseTimestamp;

  DS.SrtVttAdapter = SrtVttAdapter;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { SrtVttAdapter, parseSrtOrVtt, parseTimestamp };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
