"use strict";

/**
 * Unified DeutschStream Media Player Test Runner
 *
 * Usage:
 *   node tests/run-all.js          -> runs fast backend/unit/integration suite (default)
 *   node tests/run-all.js --e2e    -> runs live Electron E2E suite only
 *   node tests/run-all.js --all    -> runs BOTH backend + live Electron E2E suites
 */

const path = require("path");
const { spawnSync } = require("child_process");

const args = new Set(process.argv.slice(2));
const runAll = args.has("--all");
const runE2eOnly = args.has("--e2e");

function runScript(relPath) {
  const full = path.join(__dirname, relPath);
  const res = spawnSync(process.execPath, [full], { stdio: "inherit" });
  if (res.status !== 0) {
    process.exit(res.status || 1);
  }
}

if (runE2eOnly) {
  runScript("e2e-electron.js");
} else if (runAll) {
  runScript("test-suite.js");
  runScript("e2e-electron.js");
} else {
  runScript("test-suite.js");
}
