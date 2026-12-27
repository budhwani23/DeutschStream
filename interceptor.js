(function () {
  "use strict";

  if (window.__DEUTSCHSTREAM_INTERCEPTOR_LOADED__) {
    return;
  }
  window.__DEUTSCHSTREAM_INTERCEPTOR_LOADED__ = true;

  const MESSAGE_SOURCE = "DEUTSCHSTREAM_INTERCEPTOR";

  function classifySubtitleUrl(url) {
    if (!url || typeof url !== "string") return null;
    const lower = url.toLowerCase();

    // YouTube timedtext API
    if (lower.includes("/api/timedtext")) {
      return "youtube";
    }

    // Netflix timed text CDN (TTML / DFXP)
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
    } catch (err) {
      // Never break host page execution
    }
  }

  // Wrap window.fetch
  const originalFetch = window.fetch;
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
                .then((text) => forwardPayload(platform, url, text))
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
                forwardPayload(platform, url, this.responseText);
              } else if (
                this.responseType === "arraybuffer" &&
                this.response instanceof ArrayBuffer
              ) {
                const decoded = new TextDecoder("utf-8").decode(this.response);
                forwardPayload(platform, url, decoded);
              } else if (
                this.responseType === "blob" &&
                this.response instanceof Blob
              ) {
                this.response
                  .text()
                  .then((text) => forwardPayload(platform, url, text))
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
