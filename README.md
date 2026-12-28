# DeutschStream

A zero-build Manifest V3 Chrome extension that transforms any online video player (**YouTube**, **Netflix**, **Coursera**, **Vimeo**, and generic HTML5 `<video>` sites) into a progressive German immersion and spaced-repetition learning tool.

## Features

- **Progressive Immersion Slider (1%–100%):** Dynamically replaces English subtitle words with German equivalents prioritized by frequency and part of speech.
- **Lemma-Based Vocabulary Tracker:** Tracks words by base German lemma (`new` → `learning` → `known` → `mastered`). Known and mastered words remain in German regardless of the slider.
- **Shadow DOM Subtitle Overlay:** Renders isolated, fullscreen-safe hybrid subtitles with hover tooltips (`das Buch = book`) while cleanly hiding native host captions when active.
- **Periodic In-Video Quizzes (5 / 10 / 30 min):** Pauses playback after the active cue finishes to quiz a recently displayed word.
  - **Correct:** Promotes mastery and resumes playback.
  - **Wrong:** Rewinds to the start of the cue, replays at `0.7x` speed, restores `1.0x`, demotes mastery, and saves the scene timestamp for next-day review.
- **Daily SM-2 Lesson Dashboard:** Dedicated `lesson/lesson.html` page with fill-in-the-blank scene reviews (Multiple Choice & Type Answer), "Rewatch Scene" timestamp links, daily Chrome alarms, notifications, and action badge counts.

## Repository Structure

```text
DeutschStream/
├── extension/   # Zero-build Manifest V3 Chrome Extension (load this folder in chrome://extensions)
└── desktop/     # Cross-platform Electron click-through HUD for VLC, mpv/IINA, and any local player
```

## Install Chrome Extension (Load Unpacked)

1. Clone this repository:
   ```bash
   git clone https://github.com/budhwani23/DeutschStream.git
   ```
2. Open `chrome://extensions` in Google Chrome and enable **Developer mode**.
3. Click **Load unpacked** and select the **`DeutschStream/extension`** folder.
4. Open any video with English captions (YouTube, Netflix, Coursera, Vimeo, or HTML5 `<video>`) and adjust your immersion level from the extension popup.

## Desktop HUD for Local Media Players (VLC, mpv/IINA, Any Player)

Want to use DeutschStream with locally downloaded movies & shows in **VLC**, **mpv/IINA**, or **any local player** on Windows, macOS, or Linux — with two-way vocabulary sync back to Chrome?

See **[desktop/README.md](desktop/README.md)** for setup instructions (`cd desktop && npm install && npm start`).

## Quick Dev Testing

To trigger in-video quizzes every 15 seconds during testing instead of waiting 5 minutes, edit `DEBUG_QUIZ_SECONDS` in `extension/engine/quizTimer.js`:

```js
const DEBUG_QUIZ_SECONDS = 15;
```

Then reload the extension in `chrome://extensions`.
