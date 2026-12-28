"use strict";

/**
 * Windows NVIDIA RTX CUDA GPU Provider Installer for sherpa-onnx-node.
 *
 * By default, npm's `sherpa-onnx-win-x64` ships CPU-only ONNX Runtime DLLs.
 * This script downloads the official `k2-fsa/sherpa-onnx` Windows CUDA 12.x + cuDNN 9.x
 * release DLLs, backs up the original CPU DLLs, and installs the CUDA DLLs so
 * Parakeet TDT 0.6B v2 runs on your NVIDIA RTX GPU (~40-80ms per sentence, ~0% CPU).
 *
 * Usage:
 *   npm run setup-gpu       (installs NVIDIA CUDA 12.x GPU DLLs on Windows)
 *   npm run restore-cpu     (restores original CPU DLLs)
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const RESTORE_MODE = process.argv.includes("--restore");

function findWinPkgDir() {
  try {
    return path.dirname(require.resolve("sherpa-onnx-win-x64/package.json"));
  } catch (_) {
    const local = path.resolve(__dirname, "..", "node_modules", "sherpa-onnx-win-x64");
    if (fs.existsSync(local)) return local;
    return null;
  }
}

function restoreCpu(winPkgDir) {
  const backupDir = path.join(winPkgDir, ".cpu-backup");
  const marker = path.join(winPkgDir, ".gpu-provider.json");
  if (!fs.existsSync(backupDir)) {
    console.log("No CPU backup found — sherpa-onnx-win-x64 is already using default CPU DLLs.");
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
    return;
  }
  for (const name of fs.readdirSync(backupDir)) {
    fs.copyFileSync(path.join(backupDir, name), path.join(winPkgDir, name));
  }
  if (fs.existsSync(marker)) fs.unlinkSync(marker);
  console.log("Restored original CPU DLLs in", winPkgDir);
}

async function downloadToFile(url, dest) {
  const resp = await fetch(url, { redirect: "follow" });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} downloading ${url}`);
  const buf = Buffer.from(await resp.arrayBuffer());
  fs.writeFileSync(dest, buf);
}

function findDllsRecursive(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      findDllsRecursive(full, out);
    } else if (entry.name.toLowerCase().endsWith(".dll")) {
      out.push(full);
    }
  }
}

async function main() {
  if (process.platform !== "win32") {
    console.log("setup-gpu is for Windows (NVIDIA RTX CUDA). On Linux/macOS, select Auto/GPU in Settings.");
    return;
  }

  const winPkgDir = findWinPkgDir();
  if (!winPkgDir) {
    console.error("Could not find node_modules/sherpa-onnx-win-x64. Run 'npm install' in desktop/ first.");
    process.exit(1);
  }

  if (RESTORE_MODE) {
    restoreCpu(winPkgDir);
    return;
  }

  console.log("Checking latest k2-fsa/sherpa-onnx Windows CUDA 12.x release...");
  const relResp = await fetch("https://api.github.com/repos/k2-fsa/sherpa-onnx/releases?per_page=15", {
    headers: { "User-Agent": "DeutschStream-GPU-Setup" },
  });
  if (!relResp.ok) throw new Error(`GitHub API HTTP ${relResp.status}`);
  const releases = await relResp.json();
  const rel = releases.find((r) => r.tag_name && r.tag_name.startsWith("v1."));
  if (!rel) throw new Error("No v1.x sherpa-onnx release found.");

  const asset = (rel.assets || []).find(
    (a) =>
      a.name.includes("win-x64-cuda.tar.bz2") &&
      a.name.includes("cuda-12.x")
  );
  if (!asset) {
    throw new Error(`Could not find CUDA 12.x win-x64 archive in ${rel.tag_name}.`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-sherpa-cuda-"));
  const archivePath = path.join(tmpDir, asset.name);
  console.log(`Downloading ${asset.name} (${(asset.size / 1048576).toFixed(1)} MB)...`);
  await downloadToFile(asset.browser_download_url, archivePath);

  console.log("Extracting CUDA DLLs...");
  execFileSync("tar", ["-xjf", archivePath, "-C", tmpDir], { stdio: "inherit" });

  const dlls = [];
  findDllsRecursive(tmpDir, dlls);
  if (dlls.length === 0) {
    throw new Error("No DLLs found inside downloaded CUDA archive.");
  }

  // Backup existing CPU DLLs once
  const backupDir = path.join(winPkgDir, ".cpu-backup");
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
    for (const f of fs.readdirSync(winPkgDir)) {
      if (f.toLowerCase().endsWith(".dll")) {
        fs.copyFileSync(path.join(winPkgDir, f), path.join(backupDir, f));
      }
    }
  }

  let copied = 0;
  for (const dllPath of dlls) {
    const base = path.basename(dllPath);
    if (
      base.toLowerCase().includes("onnxruntime") ||
      base.toLowerCase().includes("sherpa-onnx") ||
      base.toLowerCase().includes("cargs")
    ) {
      fs.copyFileSync(dllPath, path.join(winPkgDir, base));
      copied++;
    }
  }

  fs.writeFileSync(
    path.join(winPkgDir, ".gpu-provider.json"),
    JSON.stringify(
      {
        provider: "cuda",
        release: rel.tag_name,
        asset: asset.name,
        installedAt: new Date().toISOString(),
      },
      null,
      2
    ),
    "utf8"
  );

  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (_) {}

  // Self-test that sherpa-onnx-node actually loads with the new CUDA DLLs.
  // If CUDA 12 / cuDNN 9 runtime DLLs are missing on PATH or ABI mismatches, auto-restore CPU!
  console.log("Verifying sherpa-onnx-node loads cleanly with CUDA DLLs...");
  try {
    execFileSync(process.execPath, ["-e", 'require("sherpa-onnx-node")'], {
      cwd: path.resolve(__dirname, ".."),
      stdio: "pipe",
    });
  } catch (verifyErr) {
    console.error("\nCUDA DLL verification failed (likely missing CUDA 12.x / cuDNN 9.x on PATH or ABI mismatch).");
    console.error("Details:", verifyErr && verifyErr.stderr ? verifyErr.stderr.toString().trim() : verifyErr.message);
    console.log("Automatically restoring original CPU DLLs so DeutschStream keeps working...");
    restoreCpu(winPkgDir);
    process.exit(1);
  }

  console.log(`\nSuccess! Installed & verified ${copied} CUDA GPU DLLs (${rel.tag_name}) into ${winPkgDir}`);
  console.log("Launch DeutschStream Desktop HUD and select Parakeet (GPU) or Hybrid (GPU)!");
}

main().catch((err) => {
  console.error("GPU setup failed:", err && err.message ? err.message : err);
  process.exit(1);
});
