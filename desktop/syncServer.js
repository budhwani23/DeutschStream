"use strict";

const http = require("http");
const localStore = require("./store/localStore");

const DEFAULT_SYNC_PORT = 47892;

class LocalSyncServer {
  constructor(options) {
    const opts = options || {};
    this.port = Number(opts.port) || DEFAULT_SYNC_PORT;
    this.host = "127.0.0.1";
    this.onVocabSynced = opts.onVocabSynced || function () {};
    this.server = null;
    this.sseClients = new Set();
    this.lastSyncedAt = 0;
  }

  _setCors(req, res) {
    const origin = req.headers.origin || "";
    if (!origin || origin.startsWith("chrome-extension://") || origin.startsWith("http://127.0.0.1")) {
      res.setHeader("Access-Control-Allow-Origin", origin || "*");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }

  _readBody(req) {
    return new Promise((resolve, reject) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        body += chunk;
        if (body.length > 10 * 1024 * 1024) {
          reject(new Error("Payload too large"));
          req.destroy();
        }
      });
      req.on("end", () => resolve(body));
      req.on("error", reject);
    });
  }

  notifyClients(eventName, payload) {
    const data = `event: ${eventName}\ndata: ${JSON.stringify(payload || {})}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(data);
      } catch (_) {
        this.sseClients.delete(res);
      }
    }
  }

  triggerDesktopSync() {
    const vocab = localStore.getVocab();
    this.lastSyncedAt = Date.now();
    const wordCount = Object.keys(vocab).length;
    this.notifyClients("sync_requested", { syncedAt: this.lastSyncedAt, wordCount });
    return { ok: true, vocab, wordCount, syncedAt: this.lastSyncedAt };
  }

  start() {
    if (this.server) return Promise.resolve(true);

    return new Promise((resolve) => {
      this.server = http.createServer(async (req, res) => {
        this._setCors(req, res);

        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }

        const urlPath = (req.url || "/").split("?")[0];

        if (req.method === "GET" && urlPath === "/health") {
          const vocab = localStore.getVocab();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              app: "DeutschStream Desktop",
              version: "2.1.0",
              wordCount: Object.keys(vocab).length,
              lastSyncedAt: this.lastSyncedAt,
            })
          );
          return;
        }

        if (req.method === "GET" && urlPath === "/events") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
          this.sseClients.add(res);
          req.on("close", () => {
            this.sseClients.delete(res);
          });
          return;
        }

        if (req.method === "POST" && urlPath === "/sync") {
          try {
            const raw = await this._readBody(req);
            const parsed = raw.trim() ? JSON.parse(raw) : {};
            const incomingVocab = parsed && typeof parsed.vocab === "object" ? parsed.vocab : {};
            const merged = localStore.mergeAndSaveVocab(incomingVocab);
            this.lastSyncedAt = Date.now();
            const wordCount = Object.keys(merged).length;

            this.onVocabSynced(merged, { syncedAt: this.lastSyncedAt, wordCount, source: "chrome" });

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                ok: true,
                vocab: merged,
                wordCount,
                syncedAt: this.lastSyncedAt,
              })
            );
          } catch (err) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: err.message || "Bad request" }));
          }
          return;
        }

        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Not found" }));
      });

      this.server.on("error", (err) => {
        console.warn("[DeutschStream SyncServer] Could not bind localhost sync port:", err.message);
        resolve(false);
      });

      this.server.listen(this.port, this.host, () => {
        resolve(true);
      });
    });
  }

  stop() {
    for (const res of this.sseClients) {
      try {
        res.end();
      } catch (_) {}
    }
    this.sseClients.clear();
    if (this.server) {
      try {
        this.server.close();
      } catch (_) {}
      this.server = null;
    }
  }
}

module.exports = { LocalSyncServer, DEFAULT_SYNC_PORT };
