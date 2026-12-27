(function (global) {
  "use strict";

  const DS = (global.DeutschStream = global.DeutschStream || {});

  function stripVttTags(raw) {
    if (!raw || typeof raw !== "string") return "";
    return raw
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isEnglishOrDefaultTrack(track) {
    if (!track) return false;
    const kind = (track.kind || "").toLowerCase();
    if (kind && kind !== "subtitles" && kind !== "captions") return false;
    const lang = (track.language || "").toLowerCase();
    if (!lang) return true;
    return lang === "en" || lang.startsWith("en-");
  }

  class Html5Adapter {
    constructor(video, options) {
      this.video = video;
      this.options = options || {};
      this.onCueChange = this.options.onCueChange || function () {};
      this.onCuesLoaded = this.options.onCuesLoaded || function () {};
      this.suppressNative = Boolean(this.options.suppressNative);

      this.cues = [];
      this.activeTrack = null;
      this.originalTrackModes = new Map();
      this.boundTrackListeners = [];
      this._onAddTrack = this._handleTrackListChange.bind(this);
      this._onChangeTrack = this._handleTrackListChange.bind(this);
      this._trackMutationObserver = null;
      this._destroyed = false;

      this._init();
    }

    _init() {
      if (!this.video) return;

      const trackList = this.video.textTracks;
      if (trackList && typeof trackList.addEventListener === "function") {
        trackList.addEventListener("addtrack", this._onAddTrack);
        trackList.addEventListener("change", this._onChangeTrack);
      }

      if (typeof MutationObserver === "function") {
        this._trackMutationObserver = new MutationObserver(() => {
          this._bindBestTrack();
        });
        this._trackMutationObserver.observe(this.video, {
          childList: true,
          subtree: false,
        });
      }

      this._bindBestTrack();
    }

    setSuppressNative(suppress) {
      this.suppressNative = Boolean(suppress);
      if (!this.activeTrack) return;
      if (this.suppressNative) {
        if (!this.originalTrackModes.has(this.activeTrack)) {
          this.originalTrackModes.set(this.activeTrack, this.activeTrack.mode);
        }
        if (this.activeTrack.mode === "showing" || this.activeTrack.mode === "disabled") {
          try {
            this.activeTrack.mode = "hidden";
          } catch (_) {}
        }
      } else {
        const orig = this.originalTrackModes.get(this.activeTrack);
        if (orig) {
          try {
            this.activeTrack.mode = orig;
          } catch (_) {}
        }
      }
    }

    _handleTrackListChange() {
      if (this._destroyed) return;
      this._bindBestTrack();
    }

    _selectBestTrack() {
      const tracks = this.video && this.video.textTracks;
      if (!tracks || tracks.length === 0) return null;

      let fallback = null;
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        const kind = (t.kind || "").toLowerCase();
        if (kind && kind !== "subtitles" && kind !== "captions") continue;
        if (t.mode === "showing" && isEnglishOrDefaultTrack(t)) return t;
        if (isEnglishOrDefaultTrack(t) && !fallback) fallback = t;
      }
      if (fallback) return fallback;

      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (t.mode === "showing") return t;
      }
      return tracks[0] || null;
    }

    _unbindTrackListeners() {
      for (const { track, handler } of this.boundTrackListeners) {
        try {
          track.removeEventListener("cuechange", handler);
        } catch (_) {}
      }
      this.boundTrackListeners = [];
    }

    _bindBestTrack() {
      const best = this._selectBestTrack();
      if (!best) return;

      if (this.activeTrack !== best) {
        this._unbindTrackListeners();
        this.activeTrack = best;

        if (!this.originalTrackModes.has(best)) {
          this.originalTrackModes.set(best, best.mode);
        }

        if (this.suppressNative && (best.mode === "showing" || best.mode === "disabled")) {
          try {
            best.mode = "hidden";
          } catch (_) {}
        } else if (best.mode === "disabled") {
          try {
            best.mode = "hidden";
          } catch (_) {}
        }

        const handler = () => this._handleCueChange(best);
        if (typeof best.addEventListener === "function") {
          best.addEventListener("cuechange", handler);
          this.boundTrackListeners.push({ track: best, handler });
        }
      }

      this._extractAllCues(best);
      this._handleCueChange(best);
    }

    _extractAllCues(track) {
      if (!track || !track.cues) return;
      const list = [];
      for (let i = 0; i < track.cues.length; i++) {
        const rawCue = track.cues[i];
        const text = stripVttTags(rawCue.text || "");
        if (!text) continue;
        list.push({
          startTime: Number(rawCue.startTime) || 0,
          endTime: Number(rawCue.endTime) || 0,
          text: text,
        });
      }
      list.sort((a, b) => a.startTime - b.startTime);
      this.cues = list;
      if (list.length > 0) {
        this.onCuesLoaded(this.cues);
      }
    }

    _handleCueChange(track) {
      if (this._destroyed || !track) return;
      this._extractAllCues(track);

      const active = track.activeCues;
      if (!active || active.length === 0) {
        this.onCueChange(null);
        return;
      }

      let startTime = Infinity;
      let endTime = 0;
      const parts = [];
      for (let i = 0; i < active.length; i++) {
        const c = active[i];
        const txt = stripVttTags(c.text || "");
        if (!txt) continue;
        parts.push(txt);
        if (c.startTime < startTime) startTime = c.startTime;
        if (c.endTime > endTime) endTime = c.endTime;
      }

      if (parts.length === 0) {
        this.onCueChange(null);
        return;
      }

      this.onCueChange({
        startTime: Number.isFinite(startTime) ? startTime : this.video.currentTime || 0,
        endTime: endTime || (this.video.currentTime || 0) + 2,
        text: parts.join(" "),
      });
    }

    getActiveCue(currentTime) {
      if (!this.cues || this.cues.length === 0) return null;
      const t = Number(currentTime);
      for (let i = 0; i < this.cues.length; i++) {
        const c = this.cues[i];
        if (t >= c.startTime && t <= c.endTime) {
          return c;
        }
      }
      return null;
    }

    getAllCues() {
      return this.cues;
    }

    destroy() {
      this._destroyed = true;
      this._unbindTrackListeners();

      if (this.video && this.video.textTracks && typeof this.video.textTracks.removeEventListener === "function") {
        this.video.textTracks.removeEventListener("addtrack", this._onAddTrack);
        this.video.textTracks.removeEventListener("change", this._onChangeTrack);
      }

      if (this._trackMutationObserver) {
        this._trackMutationObserver.disconnect();
        this._trackMutationObserver = null;
      }

      for (const [track, mode] of this.originalTrackModes.entries()) {
        try {
          if (mode) track.mode = mode;
        } catch (_) {}
      }
      this.originalTrackModes.clear();
      this.cues = [];
      this.activeTrack = null;
    }
  }

  DS.Html5Adapter = Html5Adapter;
  DS.stripVttTags = stripVttTags;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { Html5Adapter, stripVttTags };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
