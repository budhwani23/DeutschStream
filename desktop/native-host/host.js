#!/usr/bin/env node
"use strict";

const localStore = require("../store/localStore");

let inputBuffer = Buffer.alloc(0);

function sendMessage(obj) {
  const json = Buffer.from(JSON.stringify(obj), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  process.stdout.write(Buffer.concat([header, json]));
}

function handleMessage(msg) {
  if (!msg || typeof msg !== "object") {
    sendMessage({ ok: false, error: "Invalid message" });
    return;
  }

  try {
    switch (msg.type) {
      case "PING":
        sendMessage({
          ok: true,
          version: "2.0.0",
          storeDir: localStore.STORE_DIR,
        });
        break;

      case "GET_VOCAB":
        sendMessage({
          ok: true,
          vocab: localStore.getVocab(),
        });
        break;

      case "SYNC_VOCAB": {
        const merged = localStore.mergeAndSaveVocab(msg.vocab || {});
        sendMessage({
          ok: true,
          vocab: merged,
        });
        break;
      }

      case "SYNC_SETTINGS": {
        const next = localStore.saveSettings(msg.settings || {});
        sendMessage({
          ok: true,
          settings: next,
        });
        break;
      }

      default:
        sendMessage({ ok: false, error: `Unknown message type: ${msg.type}` });
    }
  } catch (err) {
    sendMessage({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}

process.stdin.on("data", (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);

  while (inputBuffer.length >= 4) {
    const msgLen = inputBuffer.readUInt32LE(0);
    if (msgLen === 0 || msgLen > 16 * 1024 * 1024) {
      inputBuffer = Buffer.alloc(0);
      break;
    }
    if (inputBuffer.length < 4 + msgLen) {
      break;
    }

    const body = inputBuffer.subarray(4, 4 + msgLen).toString("utf8");
    inputBuffer = inputBuffer.subarray(4 + msgLen);

    try {
      const parsed = JSON.parse(body);
      handleMessage(parsed);
    } catch (err) {
      sendMessage({ ok: false, error: "Malformed JSON" });
    }
  }
});

process.stdin.on("end", () => {
  process.exit(0);
});
