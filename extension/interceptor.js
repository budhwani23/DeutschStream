(function () {
  "use strict";

  if (window.__DEUTSCHSTREAM_INTERCEPTOR_LOADED__) {
    return;
  }
  window.__DEUTSCHSTREAM_INTERCEPTOR_LOADED__ = true;

  const MESSAGE_SOURCE = "DEUTSCHSTREAM_INTERCEPTOR";
  const fetchedEnglishForVideo = new Set();

  function classifySubtitleUrl(url) {
    if (!url || typeof url !== "string") return null;
    const lower = url.toLowerCase();

    if (lower.includes("/api/timedtext")) {
      return "youtube";
    }

    const host = (window.location && window.location.hostname) || "";
    if (
      host.includes("netflix.com") &&
      (lower.includes("nflxvideo.net") ||
        lower.includes(".dfxp") ||
        lower.includes(".ttml") ||
        lower.includes("timedtext"))
    ) {
      return "netflix";
    }

    return null;
  }

  function looksLikeSubtitlePayload(platform, text) {
    if (!text || typeof text !== "string") return false;
    const trimmed = text.trim();
    if (!trimmed) return false;
    if (platform === "youtube") {
      return (
        trimmed.startsWith("{") ||
        trimmed.startsWith("<transcript") ||
        trimmed.startsWith("<timedtext") ||
        trimmed.startsWith("<?xml")
      );
    }
    if (platform === "netflix") {
      return (
        trimmed.includes("<tt") ||
        trimmed.includes("<body") ||
        trimmed.includes("</p>")
      );
    }
    return false;
  }

  function isEnglishCode(code) {
    if (!code) return false;
    const c = String(code).toLowerCase();
    return c === "en" || c.startsWith("en-") || c.startsWith("en_") || c === "a.en";
  }

  function parseYouTubeLangInfo(url) {
    try {
      const parsed = new URL(url, window.location.origin);
      const lang = (parsed.searchParams.get("lang") || "").toLowerCase();
      const tlang = (parsed.searchParams.get("tlang") || "").toLowerCase();
      const videoId = parsed.searchParams.get("v") || "";
      const effectiveLang = tlang || lang;
      return { parsed, lang, tlang, videoId, effectiveLang };
    } catch (_) {
      return null;
    }
  }

  function findEnglishCaptionTrackUrl(interceptedParsed) {
    try {
      let playerResp = null;
      const player = document.getElementById("movie_player");
      if (player && typeof player.getPlayerResponse === "function") {
        playerResp = player.getPlayerResponse();
      }
      if (!playerResp && window.ytInitialPlayerResponse) {
        playerResp = window.ytInitialPlayerResponse;
      }

      const tracks =
        playerResp &&
        playerResp.captions &&
        playerResp.captions.playerCaptionsTracklistRenderer &&
        playerResp.captions.playerCaptionsTracklistRenderer.captionTracks;

      if (!Array.isArray(tracks) || tracks.length === 0) return null;

      // Prefer manual English captions, fall back to auto-generated (asr) English
      const manualEn = tracks.find(
        (t) => t && isEnglishCode(t.languageCode) && t.kind !== "asr" && t.baseUrl
      );
      const asrEn = tracks.find(
        (t) => t && isEnglishCode(t.languageCode) && t.baseUrl
      );
      const chosen = manualEn || asrEn;
      if (!chosen || !chosen.baseUrl) return null;

      const enUrl = new URL(chosen.baseUrl, window.location.origin);
      enUrl.searchParams.set("fmt", "json3");
      enUrl.searchParams.delete("tlang");

      // Preserve pot/c auth params from the live intercepted request if missing
      if (interceptedParsed) {
        for (const param of ["pot", "potc", "c", "cver"]) {
          if (interceptedParsed.searchParams.has(param) && !enUrl.searchParams.has(param)) {
            enUrl.searchParams.set(param, interceptedParsed.searchParams.get(param));
          }
        }
      }

      return enUrl.toString();
    } catch (_) {
      return null;
    }
  }

  const originalFetch = window.fetch;

  function forwardPayload(platform, url, payload) {
    if (!looksLikeSubtitlePayload(platform, payload)) return;
    try {
      window.postMessage(
        {
          source: MESSAGE_SOURCE,
          platform: platform,
          url: url,
          payload: payload,
        },
        "*"
      );
    } catch (_) {
      // Never break host page execution
    }
  }

  function maybeFetchEnglishYouTubeTrack(url) {
    if (typeof originalFetch !== "function") return;
    const info = parseYouTubeLangInfo(url);
    if (!info) return;

    // Already English — nothing extra needed
    if (!info.effectiveLang || isEnglishCode(info.effectiveLang)) {
      return;
    }

    const dedupeKey = info.videoId || window.location.href;
    if (fetchedEnglishForVideo.has(dedupeKey)) {
      return;
    }

    let englishUrl = null;

    // Case 1: YouTube auto-translated an English track (e.g. lang=en&tlang=de)
    if (info.tlang && isEnglishCode(info.lang)) {
      const stripped = new URL(info.parsed.toString());
      stripped.searchParams.delete("tlang");
      englishUrl = stripped.toString();
    } else {
      // Case 2: YouTube selected a non-English track (e.g. lang=de on YouTube DE)
      englishUrl = findEnglishCaptionTrackUrl(info.parsed);
    }

    if (!englishUrl) return;
    fetchedEnglishForVideo.add(dedupeKey);

    originalFetch(englishUrl, { credentials: "include" })
      .then((resp) => (resp && resp.ok ? resp.text() : ""))
      .then((text) => {
        if (text) {
          forwardPayload("youtube", englishUrl, text);
        } else {
          fetchedEnglishForVideo.delete(dedupeKey);
        }
      })
      .catch(() => {
        fetchedEnglishForVideo.delete(dedupeKey);
      });
  }

  function handleIntercepted(platform, url, text) {
    if (platform === "youtube") {
      const info = parseYouTubeLangInfo(url);
      if (info && info.effectiveLang && !isEnglishCode(info.effectiveLang)) {
        // Do not feed a German/non-English subtitle track into the EN->DE replacer;
        // instead automatically fetch the English caption track for this video.
        maybeFetchEnglishYouTubeTrack(url);
        return;
      }
    }
    forwardPayload(platform, url, text);
  }

  // Clear per-video fetch cache on YouTube SPA navigation or content reset
  window.addEventListener("yt-navigate-finish", function () {
    fetchedEnglishForVideo.clear();
  });

  window.addEventListener("message", function (event) {
    if (event.source !== window || !event.data) return;
    if (event.data.source === "DEUTSCHSTREAM_CONTENT" && event.data.type === "RESET_VIDEO") {
      fetchedEnglishForVideo.clear();
    }
  });

  // Proactive check: if YouTube captions were already fetched before interceptor loaded
  function tryProactiveYouTubeEnglishFetch() {
    if (!(window.location && window.location.hostname.includes("youtube.com"))) return;
    const ccBtn = document.querySelector('.ytp-subtitles-button[aria-pressed="true"]');
    if (!ccBtn) return;
    const videoId = new URLSearchParams(window.location.search).get("v") || window.location.href;
    if (fetchedEnglishForVideo.has(videoId)) return;
    const enUrl = findEnglishCaptionTrackUrl(null);
    if (!enUrl || typeof originalFetch !== "function") return;
    fetchedEnglishForVideo.add(videoId);
    originalFetch(enUrl, { credentials: "include" })
      .then((resp) => (resp && resp.ok ? resp.text() : ""))
      .then((text) => {
        if (text) {
          forwardPayload("youtube", enUrl, text);
        } else {
          fetchedEnglishForVideo.delete(videoId);
        }
      })
      .catch(() => {
        fetchedEnglishForVideo.delete(videoId);
      });
  }

  setTimeout(tryProactiveYouTubeEnglishFetch, 1500);
  window.addEventListener("yt-navigate-finish", function () {
    setTimeout(tryProactiveYouTubeEnglishFetch, 1200);
  });

  // Wrap window.fetch
  if (typeof originalFetch === "function") {
    window.fetch = function (...args) {
      let url = "";
      try {
        const input = args[0];
        if (typeof input === "string") {
          url = input;
        } else if (input && typeof input.url === "string") {
          url = input.url;
        }
      } catch (_) {}

      const platform = classifySubtitleUrl(url);
      const promise = originalFetch.apply(this, args);

      if (platform) {
        promise
          .then((response) => {
            if (!response || !response.ok) return;
            try {
              const cloned = response.clone();
              cloned
                .text()
                .then((text) => handleIntercepted(platform, url, text))
                .catch(() => {});
            } catch (_) {}
          })
          .catch(() => {});
      }

      return promise;
    };
  }

  // Wrap XMLHttpRequest
  const OriginalXHR = window.XMLHttpRequest;
  if (OriginalXHR && OriginalXHR.prototype) {
    const origOpen = OriginalXHR.prototype.open;
    const origSend = OriginalXHR.prototype.send;

    OriginalXHR.prototype.open = function (method, url, ...rest) {
      try {
        this.__dsUrl = typeof url === "string" ? url : String(url || "");
        this.__dsPlatform = classifySubtitleUrl(this.__dsUrl);
      } catch (_) {
        this.__dsPlatform = null;
      }
      return origOpen.call(this, method, url, ...rest);
    };

    OriginalXHR.prototype.send = function (...args) {
      if (this.__dsPlatform) {
        const platform = this.__dsPlatform;
        const url = this.__dsUrl;
        this.addEventListener("load", function () {
          try {
            if (this.status >= 200 && this.status < 300) {
              if (!this.responseType || this.responseType === "text") {
                handleIntercepted(platform, url, this.responseText);
              } else if (
                this.responseType === "arraybuffer" &&
                this.response instanceof ArrayBuffer
              ) {
                const decoded = new TextDecoder("utf-8").decode(this.response);
                handleIntercepted(platform, url, decoded);
              } else if (
                this.responseType === "blob" &&
                this.response instanceof Blob
              ) {
                this.response
                  .text()
                  .then((text) => handleIntercepted(platform, url, text))
                  .catch(() => {});
              }
            }
          } catch (_) {}
        });
      }
      return origSend.apply(this, args);
    };
  }
})();
