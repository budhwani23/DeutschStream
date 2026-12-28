(function () {
  "use strict";

  const DEFAULT_SETTINGS = {
    enabled: true,
    immersionPercent: 10,
    quizIntervalMinutes: 5,
  };

  const enabledToggle = document.getElementById("enabledToggle");
  const controlsBody = document.getElementById("controlsBody");
  const immersionSlider = document.getElementById("immersionSlider");
  const immersionValue = document.getElementById("immersionValue");
  const immersionTier = document.getElementById("immersionTier");
  const intervalButtons = Array.from(document.querySelectorAll(".interval-btn"));
  const knownCountEl = document.getElementById("knownCount");
  const learningCountEl = document.getElementById("learningCount");
  const dueCountEl = document.getElementById("dueCount");
  const openLessonBtn = document.getElementById("openLessonBtn");
  const openSummaryBtn = document.getElementById("openSummaryBtn");
  const syncDesktopBtn = document.getElementById("syncDesktopBtn");
  const lessonDuePill = document.getElementById("lessonDuePill");
  const statusMessage = document.getElementById("statusMessage");

  let currentSettings = { ...DEFAULT_SETTINGS };

  function getImmersionTier(percent) {
    if (percent <= 15) return "Starter";
    if (percent <= 35) return "Building";
    if (percent <= 65) return "Immersion";
    if (percent <= 85) return "Advanced";
    return "Full German";
  }

  function renderSettings(settings) {
    enabledToggle.checked = Boolean(settings.enabled);
    controlsBody.classList.toggle("disabled", !settings.enabled);

    const pct = Math.min(100, Math.max(1, Number(settings.immersionPercent) || 10));
    immersionSlider.value = String(pct);
    immersionValue.textContent = `${pct}%`;
    immersionTier.textContent = getImmersionTier(pct);

    const interval = Number(settings.quizIntervalMinutes);
    intervalButtons.forEach((btn) => {
      const btnMinutes = Number(btn.dataset.minutes);
      btn.classList.toggle("active", btnMinutes === interval);
    });

    const ver =
      chrome.runtime && chrome.runtime.getManifest
        ? ` • v${chrome.runtime.getManifest().version}`
        : "";
    statusMessage.textContent =
      (settings.enabled
        ? "Active on video players"
        : "Paused — native subtitles restored") + ver;
  }

  function renderStats(vocab) {
    const entries = Object.values(vocab || {});
    const now = Date.now();
    let known = 0;
    let learning = 0;
    let due = 0;

    for (const entry of entries) {
      if (!entry) continue;
      if (entry.status === "known" || entry.status === "mastered") {
        known += 1;
      } else if (entry.status === "learning") {
        learning += 1;
      }
      if (typeof entry.nextReviewAt === "number" && entry.nextReviewAt > 0 && entry.nextReviewAt <= now) {
        due += 1;
      }
    }

    knownCountEl.textContent = String(known);
    learningCountEl.textContent = String(learning);
    dueCountEl.textContent = String(due);

    if (due > 0) {
      lessonDuePill.textContent = `${due} due`;
      lessonDuePill.classList.remove("hidden");
    } else {
      lessonDuePill.classList.add("hidden");
    }
  }

  async function saveAndBroadcastSettings(patch) {
    currentSettings = { ...currentSettings, ...patch };
    renderSettings(currentSettings);

    try {
      await chrome.storage.local.set({ settings: currentSettings });
    } catch (err) {
      console.error("[DeutschStream Popup] Failed to persist settings:", err);
      return;
    }

    try {
      const tabs = await chrome.tabs.query({});
      await Promise.all(
        tabs.map((tab) => {
          if (!tab.id) return Promise.resolve();
          return chrome.tabs
            .sendMessage(tab.id, {
              type: "DEUTSCHSTREAM_SETTINGS_UPDATED",
              settings: currentSettings,
            })
            .catch(() => {});
        })
      );
    } catch (err) {
      console.warn("[DeutschStream Popup] Tab broadcast warning:", err);
    }
  }

  async function init() {
    try {
      const data = await chrome.storage.local.get(["settings", "vocab"]);
      currentSettings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
      if (!data.settings) {
        await chrome.storage.local.set({ settings: currentSettings });
      }
      renderSettings(currentSettings);
      renderStats(data.vocab || {});
    } catch (err) {
      console.error("[DeutschStream Popup] Init error:", err);
    }

    enabledToggle.addEventListener("change", () => {
      saveAndBroadcastSettings({ enabled: enabledToggle.checked });
    });

    immersionSlider.addEventListener("input", () => {
      const pct = Number(immersionSlider.value);
      immersionValue.textContent = `${pct}%`;
      immersionTier.textContent = getImmersionTier(pct);
      saveAndBroadcastSettings({ immersionPercent: pct });
    });

    intervalButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const minutes = Number(btn.dataset.minutes);
        saveAndBroadcastSettings({ quizIntervalMinutes: minutes });
      });
    });

    openLessonBtn.addEventListener("click", () => {
      chrome.tabs.create({ url: chrome.runtime.getURL("lesson/lesson.html") });
    });

    if (openSummaryBtn) {
      openSummaryBtn.addEventListener("click", async () => {
        try {
          const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (activeTab && activeTab.id) {
            await chrome.tabs.sendMessage(activeTab.id, {
              type: "DEUTSCHSTREAM_OPEN_SUMMARY",
            });
            window.close();
          }
        } catch (_) {
          statusMessage.textContent = "Open a video tab to view its summary";
        }
      });
    }

    async function runDesktopSync(silent) {
      if (!syncDesktopBtn) return;
      if (!silent) {
        syncDesktopBtn.textContent = "Syncing...";
      }
      try {
        const resp = await chrome.runtime.sendMessage({ type: "DEUTSCHSTREAM_SYNC_DESKTOP" });
        if (resp && resp.synced) {
          syncDesktopBtn.textContent = `✓ Synced (${resp.wordCount})`;
          syncDesktopBtn.classList.add("synced");
          if (!silent) {
            statusMessage.textContent = `Synced ${resp.wordCount} words via ${resp.transport}`;
          }
          setTimeout(() => {
            syncDesktopBtn.textContent = "↻ Sync Desktop";
            syncDesktopBtn.classList.remove("synced");
          }, 2500);
        } else if (!silent) {
          syncDesktopBtn.textContent = "↻ Sync Desktop";
          statusMessage.textContent = "Desktop HUD not running (start desktop app to sync)";
        }
      } catch (_) {
        if (!silent) {
          syncDesktopBtn.textContent = "↻ Sync Desktop";
          statusMessage.textContent = "Desktop sync unavailable";
        }
      }
    }

    if (syncDesktopBtn) {
      syncDesktopBtn.addEventListener("click", () => runDesktopSync(false));
      // Quiet auto-sync on popup open so stats stay fresh
      runDesktopSync(true);
    }

    // Listen to live Desktop HUD sync events while popup is open
    try {
      const es = new EventSource("http://127.0.0.1:47892/events");
      es.addEventListener("sync_requested", () => {
        runDesktopSync(true);
      });
      window.addEventListener("unload", () => es.close());
    } catch (_) {}

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      if (changes.vocab) {
        renderStats(changes.vocab.newValue || {});
      }
      if (changes.settings && changes.settings.newValue) {
        currentSettings = { ...DEFAULT_SETTINGS, ...changes.settings.newValue };
        renderSettings(currentSettings);
      }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
