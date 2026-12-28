"use strict";

const DAILY_REVIEW_ALARM = "deutschstream_daily_review";
const BADGE_REFRESH_ALARM = "deutschstream_badge_refresh";
const NOTIFICATION_ID = "deutschstream_due_notification";
const NATIVE_HOST_NAME = "com.deutschstream.host";

let _syncingFromNative = false;

async function syncVocabWithDesktopHost() {
  if (
    _syncingFromNative ||
    typeof chrome === "undefined" ||
    !chrome.runtime ||
    typeof chrome.runtime.sendNativeMessage !== "function"
  ) {
    return null;
  }

  try {
    const data = await chrome.storage.local.get(["vocab"]);
    const currentVocab = data.vocab || {};

    const response = await new Promise((resolve) => {
      try {
        chrome.runtime.sendNativeMessage(
          NATIVE_HOST_NAME,
          { type: "SYNC_VOCAB", vocab: currentVocab },
          (resp) => {
            if (chrome.runtime.lastError || !resp || !resp.ok) {
              resolve(null);
              return;
            }
            resolve(resp);
          }
        );
      } catch (_) {
        resolve(null);
      }
    });

    if (response && response.vocab) {
      const prevJson = JSON.stringify(currentVocab);
      const nextJson = JSON.stringify(response.vocab);
      if (prevJson !== nextJson) {
        _syncingFromNative = true;
        try {
          await chrome.storage.local.set({ vocab: response.vocab });
        } finally {
          _syncingFromNative = false;
        }
      }
      return response.vocab;
    }
  } catch (_) {
    // Native host is optional; ignore when not installed
  }
  return null;
}

const DEFAULT_SETTINGS = {
  enabled: true,
  immersionPercent: 10,
  quizIntervalMinutes: 5,
};

function countDueWords(vocab, nowMs) {
  const now = typeof nowMs === "number" ? nowMs : Date.now();
  let count = 0;
  for (const entry of Object.values(vocab || {})) {
    if (!entry) continue;
    if (
      typeof entry.nextReviewAt === "number" &&
      entry.nextReviewAt > 0 &&
      entry.nextReviewAt <= now
    ) {
      count += 1;
    }
  }
  return count;
}

async function updateBadge(fireNotification) {
  try {
    const data = await chrome.storage.local.get(["vocab"]);
    const dueCount = countDueWords(data.vocab || {});

    await chrome.action.setBadgeText({
      text: dueCount > 0 ? String(dueCount > 99 ? "99+" : dueCount) : "",
    });
    await chrome.action.setBadgeBackgroundColor({ color: "#f5b82e" });
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ color: "#111827" });
    }

    if (fireNotification && dueCount > 0) {
      const noun = dueCount === 1 ? "word" : "words";
      chrome.notifications.create(NOTIFICATION_ID, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon128.png"),
        title: "DeutschStream — Daily German Review",
        message: `You have ${dueCount} German ${noun} due for review today. Click to start your lesson!`,
        priority: 1,
      });
    }

    return dueCount;
  } catch (err) {
    console.error("[DeutschStream Background] Badge/notification error:", err);
    return 0;
  }
}

async function ensureAlarmsAndDefaults() {
  try {
    const data = await chrome.storage.local.get(["settings"]);
    if (!data.settings) {
      await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
    }

    const dailyAlarm = await chrome.alarms.get(DAILY_REVIEW_ALARM);
    if (!dailyAlarm) {
      chrome.alarms.create(DAILY_REVIEW_ALARM, {
        delayInMinutes: 60 * 24,
        periodInMinutes: 60 * 24,
      });
    }

    const badgeAlarm = await chrome.alarms.get(BADGE_REFRESH_ALARM);
    if (!badgeAlarm) {
      chrome.alarms.create(BADGE_REFRESH_ALARM, {
        delayInMinutes: 60,
        periodInMinutes: 60,
      });
    }

    await updateBadge(false);
  } catch (err) {
    console.error("[DeutschStream Background] Init error:", err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarmsAndDefaults();
  syncVocabWithDesktopHost();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarmsAndDefaults();
  syncVocabWithDesktopHost().then(() => updateBadge(true));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm) return;
  if (alarm.name === DAILY_REVIEW_ALARM) {
    syncVocabWithDesktopHost().then(() => updateBadge(true));
  } else if (alarm.name === BADGE_REFRESH_ALARM) {
    syncVocabWithDesktopHost().then(() => updateBadge(false));
  }
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (notificationId === NOTIFICATION_ID) {
    chrome.tabs.create({ url: chrome.runtime.getURL("lesson/lesson.html") });
    chrome.notifications.clear(notificationId);
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.vocab) {
    updateBadge(false);
    if (!_syncingFromNative) {
      syncVocabWithDesktopHost();
    }
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message) return false;
  if (message.type === "DEUTSCHSTREAM_UPDATE_BADGE") {
    updateBadge(false).then((dueCount) => sendResponse({ dueCount }));
    return true;
  }
  if (message.type === "DEUTSCHSTREAM_SYNC_DESKTOP") {
    syncVocabWithDesktopHost().then((vocab) => sendResponse({ synced: Boolean(vocab) }));
    return true;
  }
  if (message.type === "DEUTSCHSTREAM_OPEN_LESSON") {
    chrome.tabs.create({ url: chrome.runtime.getURL("lesson/lesson.html") });
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
