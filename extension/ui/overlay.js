(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  const FALLBACK_CSS = `
    :host { all: initial; position: absolute; inset: 0; z-index: 2147483640; pointer-events: none; font-family: system-ui, sans-serif; }
    .ds-root { position: relative; width: 100%; height: 100%; pointer-events: none; }
    .ds-subtitle-region { position: absolute; left: 50%; bottom: 10%; transform: translateX(-50%); max-width: 86%; pointer-events: none; }
    .ds-subtitle-region.ds-hidden { opacity: 0; visibility: hidden; }
    .ds-subtitle-box { background: rgba(10,14,24,0.85); color: #fff; font-size: 22px; padding: 8px 16px; border-radius: 8px; text-align: center; }
    .ds-de-word { position: relative; display: inline-block; color: #ffd166; font-weight: 700; border-bottom: 2px solid #f5b82e; pointer-events: auto; cursor: help; }
    .ds-tooltip { position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%); background: #0f172a; color: #fff; padding: 6px 10px; border-radius: 6px; font-size: 13px; white-space: nowrap; opacity: 0; pointer-events: none; }
    .ds-de-word:hover .ds-tooltip { opacity: 1; }
    .ds-hidden { display: none; }
  `;

  const NATIVE_CAPTION_SELECTORS = [
    ".ytp-caption-window-container",
    ".player-timedtext",
    ".vp-captions",
  ];

  function findBestContainer(video) {
    if (!video) return null;

    // Platform-specific player containers that survive fullscreen
    const ytPlayer = video.closest && video.closest(".html5-video-player");
    if (ytPlayer) return ytPlayer;

    const netflixPlayer =
      video.closest &&
      (video.closest(".watch-video--player-view") ||
        video.closest(".watch-video") ||
        video.closest("[data-uia='player']"));
    if (netflixPlayer) return netflixPlayer;

    const vimeoPlayer = video.closest && video.closest(".vp-video-wrapper");
    if (vimeoPlayer) return vimeoPlayer;

    const courseraPlayer = video.closest && video.closest(".rc-VideoMiniPlayer, .vjs-tech")
      ? video.parentElement
      : null;
    if (courseraPlayer) return courseraPlayer;

    return video.parentElement || document.body;
  }

  class SubtitleOverlay {
    constructor(video) {
      this.video = video;
      this.container = null;
      this.host = null;
      this.shadow = null;
      this.rootEl = null;
      this.subtitleRegion = null;
      this.subtitleBox = null;
      this.replayBanner = null;
      this.modalSlot = null;

      this._savedNativeStyles = new Map();
      this._nativeHidden = false;
      this._originalContainerPosition = null;
      this._onFullscreenChange = this._handleFullscreenChange.bind(this);
      this._destroyed = false;

      this._mount();
    }

    _mount() {
      this.container = findBestContainer(this.video);
      if (!this.container) return;

      this._ensureContainerPositioned(this.container);

      this.host = document.createElement("div");
      this.host.id = "deutschstream-overlay-host";
      this.host.setAttribute("data-deutschstream", "true");
      this.host.style.cssText =
        "display:block;position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483640;";

      this.shadow = this.host.attachShadow({ mode: "open" });

      const styleEl = document.createElement("style");
      styleEl.textContent = FALLBACK_CSS;
      this.shadow.appendChild(styleEl);

      this._loadExternalCss(styleEl);

      this.rootEl = document.createElement("div");
      this.rootEl.className = "ds-root";

      this.replayBanner = document.createElement("div");
      this.replayBanner.className = "ds-replay-banner ds-hidden";
      this.rootEl.appendChild(this.replayBanner);

      this.subtitleRegion = document.createElement("div");
      this.subtitleRegion.className = "ds-subtitle-region ds-hidden";

      this.subtitleBox = document.createElement("div");
      this.subtitleBox.className = "ds-subtitle-box";
      this.subtitleRegion.appendChild(this.subtitleBox);
      this.rootEl.appendChild(this.subtitleRegion);

      this.modalSlot = document.createElement("div");
      this.modalSlot.className = "ds-modal-slot";
      this.rootEl.appendChild(this.modalSlot);

      this.shadow.appendChild(this.rootEl);
      this.container.appendChild(this.host);

      document.addEventListener("fullscreenchange", this._onFullscreenChange);
      document.addEventListener("webkitfullscreenchange", this._onFullscreenChange);
    }

    _ensureContainerPositioned(el) {
      if (!el || el === document.body) return;
      try {
        const computed = global.getComputedStyle(el);
        if (computed && computed.position === "static") {
          this._originalContainerPosition = el.style.position;
          el.style.position = "relative";
        }
      } catch (_) {}
    }

    async _loadExternalCss(styleEl) {
      try {
        if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL) {
          const ver =
            chrome.runtime.getManifest && chrome.runtime.getManifest().version
              ? `?v=${encodeURIComponent(chrome.runtime.getManifest().version)}`
              : "";
          const cssUrl = chrome.runtime.getURL("ui/overlay.css") + ver;
          const resp = await fetch(cssUrl, { cache: "no-store" });
          if (resp.ok) {
            const cssText = await resp.text();
            if (!this._destroyed && styleEl) {
              styleEl.textContent = cssText;
            }
          }
        }
      } catch (_) {
        // Fallback CSS already applied inside Shadow DOM
      }
    }

    _ensureMounted() {
      if (this._destroyed || !this.host || !this.video) return;
      const fsEl =
        document.fullscreenElement || document.webkitFullscreenElement || null;
      const playerContainer = findBestContainer(this.video);

      if (fsEl && fsEl.tagName !== "VIDEO" && fsEl.contains(this.video)) {
        // Keep the overlay inside the video player container (e.g. .html5-video-player)
        // when it is already inside the fullscreen root (e.g. YouTube's scrollable ytd-watch-flexy),
        // so subtitles stay pinned to the video viewport instead of the bottom of the page.
        if (playerContainer && fsEl.contains(playerContainer)) {
          if (this.host.parentElement !== playerContainer) {
            this._ensureContainerPositioned(playerContainer);
            playerContainer.appendChild(this.host);
          }
          this.host.style.position = "absolute";
          this.host.style.width = "100%";
          this.host.style.height = "100%";
          this.container = playerContainer;
        } else {
          if (this.host.parentElement !== fsEl) {
            this._ensureContainerPositioned(fsEl);
            fsEl.appendChild(this.host);
          }
          this.host.style.position = "fixed";
          this.host.style.width = "100vw";
          this.host.style.height = "100vh";
          this.container = fsEl;
        }
      } else if (playerContainer) {
        if (this.host.parentElement !== playerContainer) {
          this._ensureContainerPositioned(playerContainer);
          playerContainer.appendChild(this.host);
        }
        this.host.style.position = "absolute";
        this.host.style.width = "100%";
        this.host.style.height = "100%";
        this.container = playerContainer;
      }
    }

    _handleFullscreenChange() {
      if (this._destroyed || !this.host) return;
      this._ensureMounted();

      // Re-apply native caption hiding if needed
      if (this._nativeHidden) {
        this.setNativeCaptionsHidden(true);
      }
    }

    setNativeCaptionsHidden(hidden) {
      this._nativeHidden = Boolean(hidden);
      const scope = this.container || document;

      if (hidden) {
        for (const selector of NATIVE_CAPTION_SELECTORS) {
          const nodes = scope.querySelectorAll
            ? scope.querySelectorAll(selector)
            : [];
          nodes.forEach((node) => {
            if (!this._savedNativeStyles.has(node)) {
              this._savedNativeStyles.set(node, {
                opacity: node.style.opacity,
                visibility: node.style.visibility,
              });
            }
            node.style.opacity = "0";
            node.style.visibility = "hidden";
          });
        }
      } else {
        for (const [node, saved] of this._savedNativeStyles.entries()) {
          try {
            node.style.opacity = saved.opacity || "";
            node.style.visibility = saved.visibility || "";
          } catch (_) {}
        }
        this._savedNativeStyles.clear();
      }
    }

    renderTokens(tokens) {
      if (this._destroyed || !this.subtitleBox || !this.subtitleRegion) return;

      if (!this.host || !this.host.isConnected) {
        this._ensureMounted();
      }

      if (!tokens || tokens.length === 0) {
        this.clearCue();
        return;
      }

      if (this._nativeHidden) {
        this.setNativeCaptionsHidden(true);
      }

      const frag = document.createDocumentFragment();
      for (const tok of tokens) {
        if (tok.replaced) {
          const span = document.createElement("span");
          span.className = `ds-de-word ds-status-${tok.status || "new"}`;
          span.textContent = tok.text;

          const tooltip = document.createElement("span");
          tooltip.className = "ds-tooltip";

          const topRow = document.createElement("span");
          topRow.className = "ds-tooltip-row";

          const speakText = tok.fullGerman || tok.german || tok.text;

          const dePart = document.createElement("span");
          dePart.className = "ds-tooltip-de";
          dePart.textContent = speakText;

          const eqPart = document.createElement("span");
          eqPart.className = "ds-tooltip-eq";
          eqPart.textContent = "=";

          const enPart = document.createElement("span");
          enPart.className = "ds-tooltip-en";
          enPart.textContent = tok.english || tok.originalEnglish;

          topRow.appendChild(dePart);
          topRow.appendChild(eqPart);
          topRow.appendChild(enPart);

          const speakBtn = document.createElement("button");
          speakBtn.type = "button";
          speakBtn.className = "ds-speak-btn";
          speakBtn.title = `Listen to pronunciation: ${speakText}`;
          speakBtn.setAttribute("aria-label", `Pronounce ${speakText}`);
          speakBtn.textContent = "🔊";
          speakBtn.addEventListener("mousedown", (e) => e.stopPropagation());
          speakBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (DS.Pronunciation && typeof DS.Pronunciation.speakGerman === "function") {
              speakBtn.classList.add("ds-speaking");
              DS.Pronunciation.speakGerman(speakText, {
                onEnd: () => speakBtn.classList.remove("ds-speaking"),
              });
            }
          });
          topRow.appendChild(speakBtn);

          if (tok.status && tok.status !== "new") {
            const meta = document.createElement("span");
            meta.className = "ds-tooltip-meta";
            meta.textContent = tok.status;
            topRow.appendChild(meta);
          }

          tooltip.appendChild(topRow);

          if (DS.Pronunciation && typeof DS.Pronunciation.toEnglishPronunciation === "function") {
            const phonetic = DS.Pronunciation.toEnglishPronunciation(speakText);
            if (phonetic) {
              const phonEl = document.createElement("span");
              phonEl.className = "ds-tooltip-phonetic";
              phonEl.textContent = `Pronounce: "${phonetic}"`;
              tooltip.appendChild(phonEl);
            }
          }

          tooltip.addEventListener("click", (e) => e.stopPropagation());
          tooltip.addEventListener("mousedown", (e) => e.stopPropagation());

          span.appendChild(tooltip);
          frag.appendChild(span);
        } else {
          frag.appendChild(document.createTextNode(tok.text));
        }
      }

      this.subtitleBox.replaceChildren(frag);
      this.subtitleRegion.classList.remove("ds-hidden");
    }

    clearCue() {
      if (!this.subtitleBox || !this.subtitleRegion) return;
      this.subtitleBox.replaceChildren();
      this.subtitleRegion.classList.add("ds-hidden");
    }

    showReplayBanner(text) {
      if (!this.replayBanner) return;
      this.replayBanner.textContent = text;
      this.replayBanner.classList.remove("ds-hidden");
    }

    hideReplayBanner() {
      if (!this.replayBanner) return;
      this.replayBanner.textContent = "";
      this.replayBanner.classList.add("ds-hidden");
    }

    getModalSlot() {
      return this.modalSlot;
    }

    getShadowRoot() {
      return this.shadow;
    }

    destroy() {
      this._destroyed = true;
      this.setNativeCaptionsHidden(false);
      document.removeEventListener("fullscreenchange", this._onFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", this._onFullscreenChange);

      if (this.host && this.host.parentElement) {
        this.host.parentElement.removeChild(this.host);
      }
      if (this.container && this._originalContainerPosition !== null) {
        try {
          this.container.style.position = this._originalContainerPosition;
        } catch (_) {}
      }

      this.host = null;
      this.shadow = null;
      this.rootEl = null;
      this.subtitleRegion = null;
      this.subtitleBox = null;
      this.replayBanner = null;
      this.modalSlot = null;
    }
  }

  DS.SubtitleOverlay = SubtitleOverlay;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { SubtitleOverlay };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
