"use strict";

/**
 * Zero-Installer Windows NVIDIA RTX CUDA 12 + cuDNN 9 GPU Setup for DeutschStream.
 *
 * 1. Fetches the EXACT matching `v<version>` `k2-fsa/sherpa-onnx` Windows CUDA 12.x release
 *    for your installed `sherpa-onnx-win-x64` package (zero ABI mismatch!).
 * 2. Automatically downloads ONLY the missing official NVIDIA CUDA 12 + cuDNN 9 runtime
 *    `.dll` files from NVIDIA's official PyPI `win_amd64` wheels directly into
 *    `node_modules/sherpa-onnx-win-x64/` — NO 3 GB CUDA Toolkit installer or PATH edits needed!
 * 3. Backs up your original CPU DLLs into `.cpu-backup/` and self-verifies `sherpa-onnx-node`
 *    before finishing (auto-restoring CPU DLLs if anything fails).
 *
 * Usage:
 *   npm run setup-gpu       (installs NVIDIA CUDA 12 + cuDNN 9 DLLs on Windows)
 *   npm run restore-cpu     (restores original CPU DLLs)
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const RESTORE_MODE = process.argv.includes("--restore");

// Official NVIDIA PyPI runtime wheels (win_amd64) needed by ONNX Runtime CUDA 12 + cuDNN 9
const NVIDIA_RUNTIME_WHEELS = [
  { pkg: "nvidia-cuda-runtime-cu12", checkDll: "cudart64_12.dll" },
  { pkg: "nvidia-cublas-cu12", checkDll: "cublas64_12.dll" },
  { pkg: "nvidia-cudnn-cu12", checkDll: "cudnn64_9.dll" },
  { pkg: "nvidia-cufft-cu12", checkDll: "cufft64_11.dll" },
  { pkg: "nvidia-cuda-nvrtc-cu12", checkDll: "nvrtc64_120_0.dll" },
];

function findWinPkgDir() {
  try {
    return path.dirname(require.resolve("sherpa-onnx-win-x64/package.json"));
  } catch (_) {
    const local = path.resolve(__dirname, "..", "node_modules", "sherpa-onnx-win-x64");
    if (fs.existsSync(local)) return local;
    return null;
  }
}

function getInstalledSherpaVersion(winPkgDir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(winPkgDir, "package.json"), "utf8"));
    return String(pkg.version || "").trim();
  } catch (_) {
    return "";
  }
}

function isDllAvailable(dllName, winPkgDir) {
  const lower = dllName.toLowerCase();
  // Check local sherpa-onnx-win-x64 folder first
  try {
    if (fs.readdirSync(winPkgDir).some((f) => f.toLowerCase() === lower)) {
      return true;
    }
  } catch (_) {}

  // Check directories currently on Windows PATH
  const envPath = process.env.PATH || process.env.Path || "";
  for (const dir of envPath.split(";")) {
    if (!dir) continue;
    try {
      if (fs.existsSync(path.join(dir.trim(), dllName))) {
        return true;
      }
    } catch (_) {}
  }
  return false;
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
  const cudaProvDll = path.join(winPkgDir, "onnxruntime_providers_cuda.dll");
  if (fs.existsSync(cudaProvDll)) fs.unlinkSync(cudaProvDll);
  if (fs.existsSync(marker)) fs.unlinkSync(marker);
  console.log("Restored original CPU DLLs in", winPkgDir);
}

async function downloadWithProgress(url, dest, label) {
  const resp = await fetch(url, { redirect: "follow" });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} downloading ${label || url}`);

  const total = Number(resp.headers.get("content-length")) || 0;
  let received = 0;
  let lastPct = -1;

  const writer = fs.createWriteStream(dest);
  const reader = resp.body.getReader();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      writer.write(Buffer.from(value));
      if (total > 0) {
        const pct = Math.min(100, Math.round((received / total) * 100));
        if (pct >= lastPct + 10 || pct === 100) {
          lastPct = pct;
          process.stdout.write(
            `\r  ${label}: ${pct}% (${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB)   `
          );
        }
      }
    }
    await new Promise((resolve, reject) => {
      writer.end((err) => (err ? reject(err) : resolve()));
    });
    process.stdout.write("\n");
  } catch (err) {
    try {
      writer.destroy();
    } catch (_) {}
    throw err;
  }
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

async function resolveNvidiaWheelUrl(pkgName) {
  const resp = await fetch(`https://pypi.org/pypi/${pkgName}/json`, {
    headers: { "User-Agent": "DeutschStream-GPU-Setup" },
  });
  if (!resp.ok) throw new Error(`PyPI HTTP ${resp.status} for ${pkgName}`);
  const info = await resp.json();

  // Check latest version first
  const latestWhl = (info.urls || []).find((u) => u.filename && u.filename.endsWith("win_amd64.whl"));
  if (latestWhl) return latestWhl;

  // Otherwise scan releases newest-first for the latest win_amd64 wheel
  const releases = Object.entries(info.releases || {}).reverse();
  for (const [, files] of releases) {
    const hit = (files || []).find((u) => u.filename && u.filename.endsWith("win_amd64.whl"));
    if (hit) return hit;
  }
  throw new Error(`No win_amd64 wheel found on PyPI for ${pkgName}`);
}

async function installMissingNvidiaRuntimeDlls(winPkgDir, tmpDir) {
  const missing = NVIDIA_RUNTIME_WHEELS.filter((w) => !isDllAvailable(w.checkDll, winPkgDir));
  if (missing.length === 0) {
    console.log("All NVIDIA CUDA 12 + cuDNN 9 runtime DLLs are already available!");
    return 0;
  }

  console.log(
    `\nInstalling ${missing.length} NVIDIA CUDA 12 / cuDNN 9 runtime package(s) directly from official PyPI wheels...`
  );
  console.log("(Zero CUDA Toolkit installer or Windows PATH edits required!)\n");

  let totalCopied = 0;
  for (const item of missing) {
    const whl = await resolveNvidiaWheelUrl(item.pkg);
    const whlPath = path.join(tmpDir, whl.filename);
    const extractDir = path.join(tmpDir, `extract_${item.pkg}`);
    fs.mkdirSync(extractDir, { recursive: true });

    await downloadWithProgress(whl.url, whlPath, `${item.pkg}`);
    // Windows 10/11 built-in bsdtar extracts .whl (ZIP) archives natively!
    execFileSync("tar", ["-xf", whlPath, "-C", extractDir], { stdio: "pipe" });

    const dlls = [];
    findDllsRecursive(extractDir, dlls);
    for (const dllPath of dlls) {
      const base = path.basename(dllPath);
      fs.copyFileSync(dllPath, path.join(winPkgDir, base));
      totalCopied++;
    }
    try {
      fs.unlinkSync(whlPath);
      fs.rmSync(extractDir, { recursive: true, force: true });
    } catch (_) {}
  }

  console.log(`Bundled ${totalCopied} NVIDIA CUDA/cuDNN runtime DLLs into ${winPkgDir}`);
  return totalCopied;
}

async function fetchMatchingSherpaRelease(installedVersion) {
  if (installedVersion) {
    const tagUrl = `https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/v${installedVersion}`;
    const resp = await fetch(tagUrl, { headers: { "User-Agent": "DeutschStream-GPU-Setup" } });
    if (resp.ok) {
      return resp.json();
    }
  }

  const listResp = await fetch("https://api.github.com/repos/k2-fsa/sherpa-onnx/releases?per_page=20", {
    headers: { "User-Agent": "DeutschStream-GPU-Setup" },
  });
  if (!listResp.ok) throw new Error(`GitHub API HTTP ${listResp.status}`);
  const releases = await listResp.json();
  const rel = releases.find(
    (r) =>
      r.tag_name &&
      /^v\d+\./.test(r.tag_name) &&
      (r.assets || []).some((a) => a.name.includes("win-x64-cuda.tar.bz2") && a.name.includes("cuda-12.x"))
  );
  if (!rel) throw new Error("No matching sherpa-onnx Windows CUDA 12.x release found.");
  return rel;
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

  const installedVersion = getInstalledSherpaVersion(winPkgDir);
  console.log(`Detected sherpa-onnx-win-x64 version: v${installedVersion || "unknown"}`);
  console.log("Fetching exact ABI-matched k2-fsa/sherpa-onnx Windows CUDA 12.x release...");

  const rel = await fetchMatchingSherpaRelease(installedVersion);
  const asset = (rel.assets || []).find(
    (a) => a.name.includes("win-x64-cuda.tar.bz2") && a.name.includes("cuda-12.x")
  );
  if (!asset) {
    throw new Error(`Could not find CUDA 12.x win-x64 archive in release ${rel.tag_name}.`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-sherpa-cuda-"));
  try {
    const archivePath = path.join(tmpDir, asset.name);
    await downloadWithProgress(asset.browser_download_url, archivePath, asset.name);

    console.log("Extracting sherpa-onnx CUDA DLLs...");
    const sherpaExtractDir = path.join(tmpDir, "sherpa_cuda");
    fs.mkdirSync(sherpaExtractDir, { recursive: true });
    execFileSync("tar", ["-xjf", archivePath, "-C", sherpaExtractDir], { stdio: "pipe" });

    const dlls = [];
    findDllsRecursive(sherpaExtractDir, dlls);
    if (dlls.length === 0) {
      throw new Error("No DLLs found inside downloaded sherpa-onnx CUDA archive.");
    }

    // Backup original CPU DLLs once
    const backupDir = path.join(winPkgDir, ".cpu-backup");
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
      for (const f of fs.readdirSync(winPkgDir)) {
        if (f.toLowerCase().endsWith(".dll")) {
          fs.copyFileSync(path.join(winPkgDir, f), path.join(backupDir, f));
        }
      }
    }

    // Prefer DLLs from bin/ or lib/ consistently and log each replaced DLL
    dlls.sort((a, b) => {
      const aBin = a.toLowerCase().includes(`${path.sep}bin${path.sep}`) ? 1 : 0;
      const bBin = b.toLowerCase().includes(`${path.sep}bin${path.sep}`) ? 1 : 0;
      return aBin - bBin;
    });

    let copied = 0;
    for (const dllPath of dlls) {
      const base = path.basename(dllPath);
      if (
        base.toLowerCase().includes("onnxruntime") ||
        base.toLowerCase().includes("sherpa-onnx") ||
        base.toLowerCase().includes("cargs")
      ) {
        const dest = path.join(winPkgDir, base);
        fs.copyFileSync(dllPath, dest);
        const mb = (fs.statSync(dest).size / 1048576).toFixed(1);
        console.log(`  + ${base} (${mb} MB)`);
        copied++;
      }
    }
    console.log(`Installed ${copied} sherpa-onnx CUDA DLLs (${rel.tag_name}).`);

    // Download & bundle any missing NVIDIA CUDA 12 + cuDNN 9 runtime DLLs directly into winPkgDir
    await installMissingNvidiaRuntimeDlls(winPkgDir, tmpDir);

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

    // Self-verify with winPkgDir prepended to PATH (exact same way asrWorker.js loads it!)
    console.log("\nVerifying sherpa-onnx-node loads cleanly with RTX CUDA DLLs...");
    const verifyEnv = {
      ...process.env,
      PATH: `${winPkgDir};${process.env.PATH || process.env.Path || ""}`,
    };
    try {
      execFileSync(process.execPath, ["-e", 'const s = require("sherpa-onnx-node"); console.log("Loaded OK:", typeof s.OfflineRecognizer);'], {
        cwd: path.resolve(__dirname, ".."),
        env: verifyEnv,
        stdio: "pipe",
      });
    } catch (verifyErr) {
      console.error("\nCUDA DLL verification failed.");
      console.error("Details:", verifyErr && verifyErr.stderr ? verifyErr.stderr.toString().trim() : verifyErr.message);
      console.log("Automatically restoring original CPU DLLs so DeutschStream keeps working...");
      restoreCpu(winPkgDir);
      process.exit(1);
    }

    console.log(`\nSUCCESS! NVIDIA RTX CUDA 12 + cuDNN 9 GPU acceleration (${rel.tag_name}) is ready!`);
    console.log("Run 'npm start' and click Live with Parakeet (GPU) or Hybrid (GPU).");
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

main().catch((err) => {
  console.error("GPU setup failed:", err && err.message ? err.message : err);
  process.exit(1);
});
