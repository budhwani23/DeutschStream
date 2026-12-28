(function () {
  "use strict";

  const DS = window.DeutschStream || {};
  const vocabTracker = new DS.VocabTracker();

  let dictionary = {};
  let reviewQueue = [];
  let currentIndex = 0;
  let sessionCorrect = 0;
  let answerMode = "choice"; // "choice" | "type"
  let currentAnswered = false;

  const progressSection = document.getElementById("progressSection");
  const progressLabel = document.getElementById("progressLabel");
  const scoreLabel = document.getElementById("scoreLabel");
  const progressFill = document.getElementById("progressFill");

  const reviewCard = document.getElementById("reviewCard");
  const wordStatusPill = document.getElementById("wordStatusPill");
  const rewatchBtn = document.getElementById("rewatchBtn");
  const rewatchTime = document.getElementById("rewatchTime");
  const sceneSentenceEl = document.getElementById("sceneSentence");
  const englishHintEl = document.getElementById("englishHint");
  const choicesContainer = document.getElementById("choicesContainer");
  const typeForm = document.getElementById("typeForm");
  const typeInput = document.getElementById("typeInput");
  const checkTypeBtn = document.getElementById("checkTypeBtn");
  const feedbackBox = document.getElementById("feedbackBox");
  const feedbackTitle = document.getElementById("feedbackTitle");
  const feedbackDetail = document.getElementById("feedbackDetail");
  const nextCardBtn = document.getElementById("nextCardBtn");

  const emptyState = document.getElementById("emptyState");
  const emptyMessage = document.getElementById("emptyMessage");
  const practiceAllBtn = document.getElementById("practiceAllBtn");

  const summaryState = document.getElementById("summaryState");
  const summarySubtitle = document.getElementById("summarySubtitle");
  const summaryCorrectEl = document.getElementById("summaryCorrect");
  const summaryAccuracyEl = document.getElementById("summaryAccuracy");
  const summaryKnownEl = document.getElementById("summaryKnown");
  const refreshBtn = document.getElementById("refreshBtn");

  const modeChoiceBtn = document.getElementById("modeChoiceBtn");
  const modeTypeBtn = document.getElementById("modeTypeBtn");

  const vocabTotalBadge = document.getElementById("vocabTotalBadge");
  const vocabListEl = document.getElementById("vocabList");

  function stripArticle(germanStr) {
    return String(germanStr || "")
      .trim()
      .replace(/^(der|die|das)\s+/i, "")
      .trim();
  }

  function formatTimestamp(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${mins}:${rem < 10 ? "0" : ""}${rem}`;
  }

  function formatNextReview(nextReviewAt) {
    if (!nextReviewAt || nextReviewAt <= 0) return "Not scheduled";
    const diffMs = nextReviewAt - Date.now();
    if (diffMs <= 0) return "Due now";
    const hours = Math.round(diffMs / 3600000);
    if (hours < 24) return `In ${hours}h`;
    const days = Math.round(diffMs / 86400000);
    return days === 1 ? "In 1 day" : `In ${days} days`;
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function buildBlankedSentenceNode(sentence, wordItem) {
    const frag = document.createDocumentFragment();
    const blankSpan = document.createElement("span");
    blankSpan.id = "activeBlankSlot";
    blankSpan.className = "blank-slot";
    blankSpan.textContent = "_______";

    if (!sentence) {
      frag.appendChild(document.createTextNode('Translate "'));
      frag.appendChild(document.createTextNode(wordItem.english || wordItem.lemma));
      frag.appendChild(document.createTextNode('" into German: '));
      frag.appendChild(blankSpan);
      return frag;
    }

    const bareGerman = stripArticle(wordItem.german || wordItem.lemma);
    const candidates = [bareGerman, wordItem.lemma, wordItem.english].filter(Boolean);

    let matched = false;
    for (const term of candidates) {
      const re = new RegExp(`\\b(${escapeRegex(term)})\\b`, "i");
      const m = re.exec(sentence);
      if (m) {
        const before = sentence.slice(0, m.index);
        const after = sentence.slice(m.index + m[0].length);
        frag.appendChild(document.createTextNode(before));
        frag.appendChild(blankSpan);
        frag.appendChild(document.createTextNode(after));
        matched = true;
        break;
      }
    }

    if (!matched) {
      frag.appendChild(document.createTextNode(sentence + " → "));
      frag.appendChild(blankSpan);
    }

    return frag;
  }

  function buildGermanDistractors(wordItem, count) {
    const targetFull = wordItem.german || wordItem.lemma;
    const targetLemma = (wordItem.lemma || "").toLowerCase();
    const pool = [];
    const seen = new Set([targetFull.toLowerCase(), targetLemma]);

    // Pull from loaded dictionary first
    for (const entry of Object.values(dictionary)) {
      if (!entry || !entry.german) continue;
      const full = entry.article ? `${entry.article} ${entry.german}` : entry.german;
      if (seen.has(full.toLowerCase()) || seen.has((entry.lemma || "").toLowerCase())) {
        continue;
      }
      seen.add(full.toLowerCase());
      pool.push(full);
    }

    const fallbacks = ["das Buch", "die Zeit", "das Haus", "der Weg", "die Frage", "gut", "schnell"];
    for (const fb of fallbacks) {
      if (!seen.has(fb.toLowerCase())) {
        pool.push(fb);
      }
    }

    return shuffle(pool).slice(0, count || 3);
  }

  function renderVocabBank() {
    const vocab = vocabTracker.getVocab();
    const entries = Object.entries(vocab).sort((a, b) => {
      const aDue = a[1].nextReviewAt || Infinity;
      const bDue = b[1].nextReviewAt || Infinity;
      return aDue - bDue;
    });

    vocabTotalBadge.textContent = `${entries.length} ${entries.length === 1 ? "word" : "words"}`;
    vocabListEl.replaceChildren();

    if (entries.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted-text";
      empty.textContent = "No German words tracked yet. Play any video with captions to start learning!";
      vocabListEl.appendChild(empty);
      return;
    }

    for (const [lemma, item] of entries) {
      const row = document.createElement("div");
      row.className = "vocab-row";

      const main = document.createElement("div");
      main.className = "vocab-main";

      const de = document.createElement("span");
      de.className = "vocab-de";
      de.textContent = item.german || lemma;

      const en = document.createElement("span");
      en.className = "vocab-en";
      en.textContent = `= ${item.english || ""}`;

      main.appendChild(de);
      main.appendChild(en);

      const meta = document.createElement("div");
      meta.className = "vocab-meta";

      const status = document.createElement("span");
      status.className = `status-pill ${item.status || "new"}`;
      status.textContent = item.status || "new";

      const streak = document.createElement("span");
      streak.textContent = `Streak: ${item.correctStreak || 0}`;

      const nextRev = document.createElement("span");
      nextRev.textContent = formatNextReview(item.nextReviewAt);

      meta.appendChild(status);
      meta.appendChild(streak);
      meta.appendChild(nextRev);

      row.appendChild(main);
      row.appendChild(meta);
      vocabListEl.appendChild(row);
    }
  }

  function renderCurrentCard() {
    if (currentIndex >= reviewQueue.length) {
      showSummary();
      return;
    }

    currentAnswered = false;
    const item = reviewQueue[currentIndex];
    const latestScene =
      Array.isArray(item.scenes) && item.scenes.length > 0
        ? item.scenes[item.scenes.length - 1]
        : null;

    progressSection.classList.remove("hidden");
    reviewCard.classList.remove("hidden");
    emptyState.classList.add("hidden");
    summaryState.classList.add("hidden");
    feedbackBox.classList.add("hidden");
    feedbackBox.className = "feedback-box hidden";

    const pct = Math.round((currentIndex / reviewQueue.length) * 100);
    progressLabel.textContent = `Card ${currentIndex + 1} of ${reviewQueue.length}`;
    scoreLabel.textContent = `${sessionCorrect} correct`;
    progressFill.style.width = `${pct}%`;

    wordStatusPill.textContent = item.status || "learning";
    wordStatusPill.className = `status-pill ${item.status || "learning"}`;

    if (latestScene && latestScene.url) {
      rewatchBtn.href = latestScene.url;
      rewatchTime.textContent = latestScene.timestamp
        ? `(${formatTimestamp(latestScene.timestamp)})`
        : "";
      rewatchBtn.classList.remove("hidden");
    } else {
      rewatchBtn.classList.add("hidden");
    }

    sceneSentenceEl.replaceChildren(
      buildBlankedSentenceNode(latestScene ? latestScene.sentence : "", item)
    );
    englishHintEl.textContent = item.english || item.lemma;

    if (answerMode === "choice") {
      choicesContainer.classList.remove("hidden");
      typeForm.classList.add("hidden");

      const correctFull = item.german || item.lemma;
      const distractors = buildGermanDistractors(item, 3);
      const options = shuffle([correctFull, ...distractors]);

      choicesContainer.replaceChildren();
      options.forEach((opt) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "choice-btn";
        btn.dataset.choice = opt;
        btn.textContent = opt;
        btn.addEventListener("click", () => handleAnswer(opt, btn));
        choicesContainer.appendChild(btn);
      });
    } else {
      choicesContainer.classList.add("hidden");
      typeForm.classList.remove("hidden");
      typeInput.value = "";
      typeInput.disabled = false;
      checkTypeBtn.disabled = false;
      setTimeout(() => typeInput.focus(), 30);
    }
  }

  function isTypedMatch(typed, item) {
    const clean = String(typed || "").trim().toLowerCase();
    if (!clean) return false;
    const full = String(item.german || "").trim().toLowerCase();
    const bare = stripArticle(full).toLowerCase();
    const lemma = String(item.lemma || "").trim().toLowerCase();
    return clean === full || clean === bare || clean === lemma;
  }

  async function handleAnswer(submitted, clickedBtn) {
    if (currentAnswered) return;
    currentAnswered = true;

    const item = reviewQueue[currentIndex];
    const correctFull = item.german || item.lemma;
    const isCorrect =
      answerMode === "choice"
        ? submitted.toLowerCase() === correctFull.toLowerCase()
        : isTypedMatch(submitted, item);

    if (isCorrect) {
      sessionCorrect += 1;
    }

    // Highlight choices
    if (answerMode === "choice") {
      const allBtns = Array.from(choicesContainer.querySelectorAll(".choice-btn"));
      allBtns.forEach((b) => {
        b.disabled = true;
        if (b.dataset.choice.toLowerCase() === correctFull.toLowerCase()) {
          b.classList.add("correct");
        }
      });
      if (!isCorrect && clickedBtn) {
        clickedBtn.classList.add("wrong");
      }
    } else {
      typeInput.disabled = true;
      checkTypeBtn.disabled = true;
    }

    const blankSlot = document.getElementById("activeBlankSlot");
    if (blankSlot) {
      blankSlot.textContent = stripArticle(correctFull);
      blankSlot.classList.add(isCorrect ? "filled-correct" : "filled-wrong");
    }

    const latestScene =
      Array.isArray(item.scenes) && item.scenes.length > 0
        ? item.scenes[item.scenes.length - 1]
        : null;

    const updated = await vocabTracker.recordQuizResult(
      item.lemma,
      isCorrect,
      latestScene,
      {
        german: correctFull,
        english: item.english,
      }
    );

    const nextIntervalText = updated
      ? updated.intervalDays === 1
        ? "Next review in 1 day"
        : `Next review in ${updated.intervalDays} days`
      : "";

    feedbackBox.classList.remove("hidden");
    feedbackBox.classList.add(isCorrect ? "correct" : "wrong");

    if (isCorrect) {
      feedbackTitle.textContent = `Richtig! ${correctFull} = ${item.english}`;
      feedbackDetail.textContent = `Status: ${updated ? updated.status : item.status} • Streak: ${updated ? updated.correctStreak : 1} • ${nextIntervalText}`;
    } else {
      feedbackTitle.textContent = `Correct answer: ${correctFull} (${item.english})`;
      feedbackDetail.textContent = `Demoted to learning • ${nextIntervalText}`;
    }

    scoreLabel.textContent = `${sessionCorrect} correct`;
    renderVocabBank();
  }

  function showSummary() {
    progressFill.style.width = "100%";
    reviewCard.classList.add("hidden");
    emptyState.classList.add("hidden");
    summaryState.classList.remove("hidden");

    const total = reviewQueue.length;
    const accuracy = total > 0 ? Math.round((sessionCorrect / total) * 100) : 100;
    const vocab = vocabTracker.getVocab();
    const knownCount = Object.values(vocab).filter(
      (v) => v && (v.status === "known" || v.status === "mastered")
    ).length;

    summarySubtitle.textContent = `You reviewed ${total} German ${total === 1 ? "word" : "words"}. Your spaced-repetition schedule has been updated.`;
    summaryCorrectEl.textContent = `${sessionCorrect}/${total}`;
    summaryAccuracyEl.textContent = `${accuracy}%`;
    summaryKnownEl.textContent = String(knownCount);
    renderVocabBank();
  }

  function showEmptyState() {
    progressSection.classList.add("hidden");
    reviewCard.classList.add("hidden");
    summaryState.classList.add("hidden");
    emptyState.classList.remove("hidden");

    const allWords = Object.keys(vocabTracker.getVocab());
    if (allWords.length > 0) {
      emptyMessage.textContent =
        "No words are due right now! Your spaced-repetition intervals are up to date.";
      practiceAllBtn.classList.remove("hidden");
    } else {
      emptyMessage.textContent =
        "You have no German words tracked yet. Watch a video on YouTube, Netflix, or any HTML5 player with DeutschStream enabled to start learning!";
      practiceAllBtn.classList.add("hidden");
    }
  }

  function startSession(words) {
    reviewQueue = words.slice();
    currentIndex = 0;
    sessionCorrect = 0;
    if (reviewQueue.length === 0) {
      showEmptyState();
    } else {
      renderCurrentCard();
    }
  }

  async function loadDueAndStart() {
    const vocab = await vocabTracker.load();
    renderVocabBank();
    const due = DS.getDueWords(vocab);
    startSession(due);
  }

  async function init() {
    try {
      const ver =
        chrome.runtime.getManifest && chrome.runtime.getManifest().version
          ? `?v=${encodeURIComponent(chrome.runtime.getManifest().version)}`
          : "";
      const resp = await fetch(chrome.runtime.getURL("data/de_freq_1000.json") + ver, {
        cache: "no-store",
      });
      if (resp.ok) {
        dictionary = await resp.json();
      }
    } catch (_) {}

    await loadDueAndStart();

    modeChoiceBtn.addEventListener("click", () => {
      answerMode = "choice";
      modeChoiceBtn.classList.add("active");
      modeTypeBtn.classList.remove("active");
      if (!currentAnswered && reviewQueue.length > 0 && currentIndex < reviewQueue.length) {
        renderCurrentCard();
      }
    });

    modeTypeBtn.addEventListener("click", () => {
      answerMode = "type";
      modeTypeBtn.classList.add("active");
      modeChoiceBtn.classList.remove("active");
      if (!currentAnswered && reviewQueue.length > 0 && currentIndex < reviewQueue.length) {
        renderCurrentCard();
      }
    });

    typeForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!currentAnswered) {
        handleAnswer(typeInput.value, null);
      }
    });

    document.querySelectorAll(".umlaut-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (typeInput.disabled) return;
        const ch = btn.dataset.char || "";
        const start = typeInput.selectionStart || typeInput.value.length;
        const end = typeInput.selectionEnd || typeInput.value.length;
        typeInput.value =
          typeInput.value.slice(0, start) + ch + typeInput.value.slice(end);
        typeInput.focus();
        typeInput.setSelectionRange(start + ch.length, start + ch.length);
      });
    });

    nextCardBtn.addEventListener("click", () => {
      currentIndex += 1;
      renderCurrentCard();
    });

    practiceAllBtn.addEventListener("click", () => {
      const vocab = vocabTracker.getVocab();
      const all = Object.entries(vocab).map(([lemma, entry]) => ({ lemma, ...entry }));
      startSession(shuffle(all).slice(0, 15));
    });

    refreshBtn.addEventListener("click", () => {
      loadDueAndStart();
    });

    document.addEventListener("keydown", (e) => {
      if (reviewCard.classList.contains("hidden")) return;
      if (currentAnswered && e.key === "Enter") {
        e.preventDefault();
        nextCardBtn.click();
        return;
      }
      if (!currentAnswered && answerMode === "choice" && e.key >= "1" && e.key <= "4") {
        const btns = choicesContainer.querySelectorAll(".choice-btn");
        const target = btns[Number(e.key) - 1];
        if (target) {
          e.preventDefault();
          target.click();
        }
      }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
