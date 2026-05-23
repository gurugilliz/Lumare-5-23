/**
 * Pre-build script: copies Python and Node.js runtimes into electron/runtimes/
 * so electron-builder can bundle them as extraResources.
 *
 * Run: node electron/bundle-runtimes.js
 *
 * This creates:
 *   electron/runtimes/python/  — embedded Python (pythonw.exe, DLLs, Lib, Scripts)
 *   electron/runtimes/node/    — node.exe + npm
 */

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const RUNTIMES_DIR = path.join(__dirname, "runtimes");

function copyDirSync(src, dest) {
  if (!fs.existsSync(src)) {
    console.error(`  Source not found: ${src}`);
    return;
  }
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      // Skip known heavy/unnecessary directories
      const skip = ["test", "tests", "__pycache__", "idle_test", "tkinter", "turtledemo", "ensurepip", "distutils"];
      if (skip.includes(entry.name.toLowerCase())) continue;
      copyDirSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function bundlePython() {
  console.log("Bundling Python runtime...");

  // Find Python installation
  let pythonDir;
  try {
    const pythonPath = execSync("where python", { encoding: "utf8" }).trim().split("\n")[0].trim();
    pythonDir = path.dirname(pythonPath);
  } catch {
    pythonDir = path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python312");
  }

  if (!fs.existsSync(pythonDir)) {
    console.error(`Python directory not found: ${pythonDir}`);
    return;
  }

  const dest = path.join(RUNTIMES_DIR, "python");
  fs.mkdirSync(dest, { recursive: true });

  // Copy essential files
  const essentialFiles = ["python.exe", "pythonw.exe", "python3.dll", "python312.dll", "vcruntime140.dll", "vcruntime140_1.dll"];
  for (const f of essentialFiles) {
    const src = path.join(pythonDir, f);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(dest, f));
      console.log(`  Copied ${f}`);
    }
  }

  // Copy DLLs directory
  const dllsSrc = path.join(pythonDir, "DLLs");
  if (fs.existsSync(dllsSrc)) {
    copyDirSync(dllsSrc, path.join(dest, "DLLs"));
    console.log("  Copied DLLs/");
  }

  // Copy Lib (standard library) — skip heavy parts
  const libSrc = path.join(pythonDir, "Lib");
  if (fs.existsSync(libSrc)) {
    copyDirSync(libSrc, path.join(dest, "Lib"));
    console.log("  Copied Lib/ (filtered)");
  }

  // Copy Scripts (pip, uvicorn, etc.)
  const scriptsSrc = path.join(pythonDir, "Scripts");
  if (fs.existsSync(scriptsSrc)) {
    copyDirSync(scriptsSrc, path.join(dest, "Scripts"));
    console.log("  Copied Scripts/");
  }

  // Copy site-packages (the backend dependencies)
  const sitePackages = path.join(pythonDir, "Lib", "site-packages");
  const destSitePackages = path.join(dest, "Lib", "site-packages");
  if (fs.existsSync(sitePackages)) {
    copyDirSync(sitePackages, destSitePackages);
    console.log("  Copied Lib/site-packages/");
  }

  const size = execSync(`powershell -command "(Get-ChildItem -Recurse '${dest}' | Measure-Object -Property Length -Sum).Sum / 1MB"`, { encoding: "utf8" }).trim();
  console.log(`  Python bundle: ~${Math.round(parseFloat(size))}MB`);
}

function bundleNode() {
  console.log("Bundling Node.js runtime...");

  let nodeDir;
  try {
    const nodePath = execSync("where node", { encoding: "utf8" }).trim().split("\n")[0].trim();
    nodeDir = path.dirname(nodePath);
  } catch {
    nodeDir = "C:\\Program Files\\nodejs";
  }

  if (!fs.existsSync(nodeDir)) {
    console.error(`Node.js directory not found: ${nodeDir}`);
    return;
  }

  const dest = path.join(RUNTIMES_DIR, "node");
  fs.mkdirSync(dest, { recursive: true });

  // Copy node.exe
  fs.copyFileSync(path.join(nodeDir, "node.exe"), path.join(dest, "node.exe"));
  console.log("  Copied node.exe");

  // Copy npm files
  const npmFiles = ["npm", "npm.cmd", "npx", "npx.cmd"];
  for (const f of npmFiles) {
    const src = path.join(nodeDir, f);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(dest, f));
    }
  }
  console.log("  Copied npm/npx scripts");

  // Copy node_modules/npm (npm's own code)
  const npmModules = path.join(nodeDir, "node_modules");
  if (fs.existsSync(npmModules)) {
    copyDirSync(npmModules, path.join(dest, "node_modules"));
    console.log("  Copied node_modules/ (npm internals)");
  }

  const size = execSync(`powershell -command "(Get-ChildItem -Recurse '${dest}' | Measure-Object -Property Length -Sum).Sum / 1MB"`, { encoding: "utf8" }).trim();
  console.log(`  Node.js bundle: ~${Math.round(parseFloat(size))}MB`);
}

// Also install frontend dependencies into the resources copy
function bundleFrontendDeps() {
  console.log("Installing frontend dependencies for bundle...");
  const frontendDir = path.join(__dirname, "..", "frontend");
  try {
    execSync("npm ci --omit=dev", { cwd: frontendDir, stdio: "inherit" });
    console.log("  Frontend deps installed");
  } catch {
    console.log("  Falling back to npm install");
    execSync("npm install --omit=dev", { cwd: frontendDir, stdio: "inherit" });
  }
}

// Clean previous bundle
if (fs.existsSync(RUNTIMES_DIR)) {
  console.log("Cleaning previous runtimes bundle...");
  fs.rmSync(RUNTIMES_DIR, { recursive: true, force: true });
}

bundlePython();
bundleNode();
console.log("\nRuntimes bundled successfully!");
console.log("Now run: npm run build:win");
