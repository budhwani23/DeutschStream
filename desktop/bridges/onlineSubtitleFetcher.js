"use strict";

const path = require("path");

/**
 * Strips release tags (1080p, BluRay, x264, etc.) from local video filenames
 * so online subtitle search returns accurate matches for WMP / Kodi / VLC movies.
 */
function cleanMediaQuery(raw) {
  const base = path.basename(String(raw || ""), path.extname(String(raw || "")));
  return base
    .replace(/[._-]+/g, " ")
    .replace(/\b(2160p|1080p|720p|480p|4k|uhd|hdr|bluray|bdrip|brrip|webrip|web dl|webdl|hdtv|dvdrip|x264|x265|h264|h265|hevc|av1|aac|ac3|dts|atmos|10bit|remux|yts|yify|rarbg|amzn|nf|dsnp)\b.*/i, "")
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 1-Click Online Subtitle Fetcher (OpenSubtitles REST API v1).
 * Allows WMP / Kodi / VLC users to search & load exact human-written English .srt
 * subtitles directly into DeutschStream (100% accuracy, 0% ASR CPU).
 */
class OnlineSubtitleFetcher {
  constructor(options) {
    const opts = options || {};
    this.apiBase = String(opts.apiBase || "https://api.opensubtitles.com/api/v1").replace(/\/$/, "");
    this.userAgent = opts.userAgent || "DeutschStreamDesktop v2.4";
    this.fetchImpl = opts.fetchImpl || globalThis.fetch;
  }

  async search(rawQuery, apiKey) {
    const key = String(apiKey || "").trim();
    const cleaned = cleanMediaQuery(rawQuery) || String(rawQuery || "").trim();
    if (!cleaned) {
      return { ok: false, error: "Enter a movie or show title to search.", results: [] };
    }
    if (!key) {
      return {
        ok: false,
        error:
          "Add a free OpenSubtitles API key in Settings (⚙) to enable 1-click subtitle downloads (opensubtitles.com -> API Consumers).",
        results: [],
      };
    }

    const url = `${this.apiBase}/subtitles?query=${encodeURIComponent(cleaned)}&languages=en&order_by=download_count`;
    const resp = await this.fetchImpl(url, {
      method: "GET",
      headers: {
        "Api-Key": key,
        "User-Agent": this.userAgent,
        Accept: "application/json",
      },
    });

    if (!resp.ok) {
      return {
        ok: false,
        error: `OpenSubtitles search failed (HTTP ${resp.status}). Check your API key.`,
        results: [],
      };
    }

    const data = await resp.json();
    const items = Array.isArray(data && data.data) ? data.data : [];
    const results = items
      .map((item) => {
        const attr = item.attributes || {};
        const file = Array.isArray(attr.files) && attr.files[0];
        if (!file || !file.file_id) return null;
        return {
          fileId: file.file_id,
          fileName: file.file_name || attr.release || `${cleaned}.srt`,
          release: attr.release || file.file_name || cleaned,
          title:
            (attr.feature_details && attr.feature_details.movie_name) ||
            attr.release ||
            cleaned,
          downloads: Number(attr.download_count) || 0,
          hearingImpaired: Boolean(attr.hearing_impaired),
        };
      })
      .filter(Boolean)
      .slice(0, 12);

    return { ok: true, query: cleaned, results };
  }

  async download(fileId, fileName, apiKey) {
    const key = String(apiKey || "").trim();
    if (!key) {
      return { ok: false, error: "Missing OpenSubtitles API key in Settings (⚙)." };
    }
    if (!fileId) {
      return { ok: false, error: "Missing subtitle file ID." };
    }

    const resp = await this.fetchImpl(`${this.apiBase}/download`, {
      method: "POST",
      headers: {
        "Api-Key": key,
        "User-Agent": this.userAgent,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ file_id: Number(fileId) }),
    });

    if (!resp.ok) {
      return { ok: false, error: `OpenSubtitles download failed (HTTP ${resp.status}).` };
    }

    const meta = await resp.json();
    if (!meta || !meta.link) {
      return { ok: false, error: "OpenSubtitles did not return a download link." };
    }

    const srtResp = await this.fetchImpl(meta.link);
    if (!srtResp.ok) {
      return { ok: false, error: `Failed fetching .srt file (HTTP ${srtResp.status}).` };
    }

    const content = await srtResp.text();
    return {
      ok: true,
      source: "opensubtitles",
      fileName: meta.file_name || fileName || "opensubtitles.en.srt",
      content,
    };
  }
}

module.exports = { OnlineSubtitleFetcher, cleanMediaQuery };
